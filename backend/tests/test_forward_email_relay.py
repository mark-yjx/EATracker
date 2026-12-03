import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

TOKEN = "synthetic-relay-token-longer-than-32-characters"


@pytest.mark.parametrize("status", [202, 302, 503])
def test_relay_delivers_exact_bytes_and_never_follows_redirect_or_prints_private_content(status):
    received = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            received.append(
                (dict(self.headers), self.rfile.read(int(self.headers["Content-Length"])))
            )
            self.send_response(status)
            if status == 302:
                self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/leak")
            self.end_headers()
            self.wfile.write(
                b'{"message_id":"retained-id","duplicate":false,"private":"do-not-log"}'
            )

        def do_GET(self):
            received.append("redirect-followed")
            self.send_response(200)
            self.end_headers()

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        result = subprocess.run(  # noqa: S603 - fixed local module and synthetic HTTP fixture
            [
                sys.executable,
                "-m",
                "scripts.forward_email",
                "--url",
                f"http://127.0.0.1:{server.server_port}/api/email-intake/receive",
                "--allow-local-http",
                "--recipient",
                "intake@synthetic.example",
                "--delivery-id",
                "provider-retry-1",
            ],
            input=b"original-private-email\r\n",
            env={**os.environ, "DONUT_EMAIL_INTAKE_TOKEN": TOKEN},
            capture_output=True,
            timeout=10,
            check=False,
        )
        assert result.returncode == (0 if status == 202 else 1)
        assert len(received) == 1
        headers, body = received[0]
        assert body == b"original-private-email\r\n"
        assert headers["Authorization"] == "Bearer " + TOKEN
        assert headers["X-Delivery-Id"] == "provider-retry-1"
        for private in (TOKEN, "original-private-email", "do-not-log"):
            assert private not in (result.stdout + result.stderr).decode()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)
