"""Exercise real SMTP, forwarding and gateway access only in isolated CD databases."""

# ruff: noqa: S101 -- executable assertions in a guarded, disposable CD smoke test

import http.client
import json
import os
import re
import secrets
import smtplib
import time
from http.cookies import SimpleCookie
from urllib.parse import urlsplit
from uuid import uuid4

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.session import make_engine
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password
from app.modules.cases.models import Case


def main():
    if not re.fullmatch(r"donut-cd-[0-9a-f]{16}", os.environ.get("DONUT_CD_VALIDATION", "")):
        raise ValueError("SMTP smoke is restricted to disposable CD projects")
    settings = Settings()
    if not settings.smtp_mailbox_config_file:
        raise ValueError("SMTP mailbox is not enabled")
    origin = settings.allowed_origins[0]
    engine = make_engine(settings)
    password = secrets.token_urlsafe(32)
    usernames = ["smtp-smoke-" + uuid4().hex for _ in range(2)]
    with Session(engine) as db:
        foreign = OperationsTeam(name="SMTP smoke foreign " + uuid4().hex)
        db.add(foreign)
        db.flush()
        for name, team in zip(usernames, [settings.email_intake_team_id, foreign.id], strict=True):
            user = User(
                username=name,
                display_name="Disposable SMTP smoke",
                password_hash=hash_password(password),
                operations_team_id=team,
            )
            db.add(user)
            db.flush()
            db.add(UserCapability(user_id=user.id, capability="operations"))
        db.commit()
        before = db.scalar(select(func.count()).select_from(Case))

    def request(method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("web", 8080, timeout=15)
        try:
            data = json.dumps(body).encode() if isinstance(body, dict) else body
            connection.request(
                method,
                path,
                data,
                {
                    "Content-Type": "application/json",
                    "Host": urlsplit(origin).netloc,
                    **(headers or {}),
                },
            )
            response = connection.getresponse()
            return response.status, response.getheaders(), response.read()
        finally:
            connection.close()

    def login(username):
        status, headers, _ = request(
            "POST",
            "/api/auth/login",
            {"username": username, "password": password},
            {"Origin": origin},
        )
        assert status == 200, "SMTP smoke login failed"
        cookies = SimpleCookie()
        for key, value in headers:
            if key.lower() == "set-cookie":
                cookies.load(value)
        return {
            "Cookie": "; ".join(f"{key}={item.value}" for key, item in cookies.items()),
            "Origin": origin,
            "X-CSRF-Token": cookies[settings.csrf_cookie].value,
        }

    own, foreign_headers = [login(username) for username in usernames]
    assert request("GET", "/test-mailbox/")[0] == 401
    assert request("GET", "/test-mailbox/", headers=foreign_headers)[0] == 403
    assert request("GET", "/test-mailbox/", headers=own)[0] == 200
    assert request("DELETE", "/test-mailbox/api/v1/messages", headers=own)[0] == 403
    assert (
        request("POST", "/api/email-intake/smtp-samples", {"kind": "csv"}, foreign_headers)[0]
        == 403
    )
    assert (
        request(
            "POST",
            "/api/email-intake/smtp-samples",
            {"kind": "csv"},
            {"Cookie": own["Cookie"], "Origin": origin},
        )[0]
        == 403
    )
    status, _, body = request("GET", "/api/email-intake/configuration", headers=own)
    assert status == 200 and json.loads(body)["smtp_mailbox_enabled"]
    with smtplib.SMTP("mailpit", 1025, timeout=10) as smtp:
        try:
            smtp.sendmail(
                "coordinator@donut.test",
                ["wrong@donut.test"],
                b"Subject: Rejected\r\n\r\nWrong recipient",
            )
        except smtplib.SMTPRecipientsRefused:
            pass
        else:
            raise AssertionError("Unexpected SMTP recipient accepted")
    for kind in ("csv", "xlsx", "text", "duplicate"):
        assert request("POST", "/api/email-intake/smtp-samples", {"kind": kind}, own)[0] == 202
    deadline = time.monotonic() + 60
    received = []
    while time.monotonic() < deadline:
        status, _, body = request("GET", "/api/email-intake?limit=25&offset=0", headers=own)
        assert status == 200
        received = json.loads(body)
        worker = http.client.HTTPConnection("email-worker", 8090, timeout=10)
        try:
            worker.request("GET", "/health")
            state = json.loads(worker.getresponse().read())
        finally:
            worker.close()
        if len(received) >= 4 and state["counts"].get("delivered") == 5:
            break
        time.sleep(1)
    # Mailpit can retain the same MIME for both submissions. In that case DONUT
    # correctly aliases two acknowledged deliveries to one immutable source.
    assert 4 <= len(received) <= 5, "Not all SMTP messages reached DONUT"
    assert state["counts"].get("delivered") == 5
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(Case)) == before
    status, _, body = request("GET", "/test-mailbox/api/v1/messages", headers=own)
    assert status == 200, f"Mailbox API returned {status}: {body[:200]!r}"
    messages = json.loads(body)["messages"]
    assert len(messages) == 5
    mailpit_id = messages[0]["ID"]
    status, _, raw = request("GET", f"/test-mailbox/api/v1/message/{mailpit_id}/raw", headers=own)
    assert status == 200
    assert settings.email_intake_token is not None
    status, _, body = request(
        "POST",
        "/api/email-intake/receive",
        raw,
        {
            "Content-Type": "message/rfc822",
            "Authorization": "Bearer " + settings.email_intake_token.get_secret_value(),
            "X-Envelope-To": settings.email_intake_recipient,
            "X-Delivery-ID": "mailpit-" + mailpit_id,
        },
    )
    assert status == 202 and json.loads(body)["duplicate"]
    message_id = json.loads(body)["message_id"]
    assert request("GET", f"/api/email-intake/{message_id}/original", headers=own)[2] == raw

    duplicates = [item for item in received if "DUPLICATE" in item["subject"]]
    assert 1 <= len(duplicates) <= 2
    for index, message in enumerate([duplicates[0], duplicates[-1]]):
        base = "/api/email-intake/" + message["id"]
        detail = json.loads(request("GET", base, headers=own)[2])
        part = next(part for part in detail["parts"] if part["review_kind"] == "csv")
        status, _, body = request("POST", base + "/previews", {"part_id": part["id"]}, own)
        assert status == 201
        preview = json.loads(body)
        if index == 0:
            assert preview["counts"]["ready"] == 1
            status, _, body = request(
                "POST",
                f"/api/case-imports/{preview['id']}/confirm",
                {
                    "preview_version": preview["preview_version"],
                    "excluded_row_ids": [],
                    "group_choices": [],
                },
                own,
            )
            assert status == 200 and json.loads(body)["result"]["created"] == 1
        else:
            assert preview["counts"]["duplicate"] == 1
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(Case)) == before + 1
    engine.dispose()
    print(
        "SMTP samples, envelope rejection, exact retained MIME, receiver replay, "
        "explicit confirmation, duplicate prevention and gateway team/CSRF access passed"
    )


if __name__ == "__main__":
    main()
