"""Durable Mailpit polling adapter. SMTP acceptance is separate from DONUT receipt."""

import argparse
import json
import re
import signal
import sqlite3
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import UUID

from app.core.smtp_mailbox import MailboxConfig, read_config

MAX_BYTES = 15 * 1024 * 1024
MAILPIT = "http://mailpit:8025/test-mailbox"
RECEIVER = "http://api:8000/api/email-intake/receive"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(
    url: str, data: bytes | None = None, headers: dict | None = None, *, limit: int = MAX_BYTES
) -> bytes:
    opener = build_opener(ProxyHandler({}), NoRedirect())
    # Callers use fixed Docker service origins and validated Mailpit IDs only.
    with opener.open(Request(url, data=data, headers=headers or {}), timeout=12) as response:  # noqa: S310
        content = response.read(limit + 1)
        if len(content) > limit:
            raise ValueError("Response exceeds size limit")
        return content


class Forwarder:
    def __init__(self, config: MailboxConfig, database: Path):
        self.config = config
        self.database = database
        self.stop = threading.Event()
        self.last_poll = 0.0
        self.error: str | None = None

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.database, timeout=15)
        try:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute(
                "CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, status TEXT NOT NULL, "
                "attempts INTEGER NOT NULL, retry_at REAL NOT NULL, receipt TEXT, error TEXT)"
            )
            yield db
        finally:
            db.close()

    def poll_once(self) -> None:
        start, total = 0, 1
        with self.connect() as db:
            while start < total and not self.stop.is_set():
                listing = json.loads(
                    request(
                        f"{MAILPIT}/api/v1/messages?start={start}&limit=100", limit=2 * 1024 * 1024
                    )
                )
                messages = listing["messages"]
                total = listing["total"]
                if not messages:
                    break
                for message in messages:
                    mid = message["ID"]
                    if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,100}", mid):
                        raise ValueError("Invalid Mailpit message ID")
                    existing = db.execute(
                        "SELECT status,attempts,retry_at FROM deliveries WHERE id=?", (mid,)
                    ).fetchone()
                    if existing and (existing[0] == "delivered" or existing[2] > time.time()):
                        continue
                    attempts = (existing[1] if existing else 0) + 1
                    try:
                        raw = request(f"{MAILPIT}/api/v1/message/{mid}/raw")
                        receipt = json.loads(
                            request(
                                RECEIVER,
                                raw,
                                {
                                    "Authorization": "Bearer "
                                    + self.config.receiver_token.get_secret_value(),
                                    "Content-Type": "message/rfc822",
                                    "X-Envelope-To": self.config.recipient,
                                    "X-Delivery-ID": "mailpit-" + mid,
                                },
                                limit=4096,
                            )
                        )
                        receipt_id = str(UUID(receipt["message_id"]))
                        db.execute(
                            "INSERT OR REPLACE INTO deliveries VALUES (?,?,?,?,?,?)",
                            (mid, "delivered", attempts, 0, receipt_id, None),
                        )
                    except Exception as error:
                        # Never log the MIME, credential, or exception response body.
                        code = (
                            f"HTTP {error.code}"
                            if isinstance(error, HTTPError)
                            else type(error).__name__
                        )
                        retry_at = time.time() + min(30, 2 ** min(attempts, 5))
                        db.execute(
                            "INSERT OR REPLACE INTO deliveries VALUES (?,?,?,?,?,?)",
                            (mid, "retrying", attempts, retry_at, None, code),
                        )
                    db.commit()
                start += len(messages)
        self.last_poll = time.time()
        self.error = None

    def summary(self) -> dict:
        with self.connect() as db:
            counts = dict(
                db.execute("SELECT status,count(*) FROM deliveries GROUP BY status").fetchall()
            )
        return {
            "polling": self.error is None and time.time() - self.last_poll < 60,
            "counts": counts,
            "error": self.error,
        }

    def loop(self) -> None:
        while not self.stop.is_set():
            try:
                self.poll_once()
            except Exception as error:
                self.error = type(error).__name__
            self.stop.wait(2)


def handler_for(worker: Forwarder):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            if self.path != "/health":
                self.send_error(404)
                return
            status = worker.summary()
            data = json.dumps(status).encode()
            self.send_response(200 if status["polling"] else 503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        request("http://127.0.0.1:8090/health", limit=4096)
        return
    worker = Forwarder(
        read_config("/run/donut-mailbox/config.json"),
        Path("/var/lib/donut-mail-worker/deliveries.sqlite3"),
    )
    server = ThreadingHTTPServer(("0.0.0.0", 8090), handler_for(worker))  # noqa: S104 -- private Docker network only
    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, lambda *_: worker.stop.set())
    thread = threading.Thread(target=worker.loop, daemon=True)
    thread.start()
    server.timeout = 1
    try:
        while not worker.stop.is_set():
            server.handle_request()
    finally:
        worker.stop.set()
        server.server_close()
        thread.join(timeout=15)


if __name__ == "__main__":
    main()
