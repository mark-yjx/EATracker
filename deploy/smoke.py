"""Run only in an isolated CD database; never run against the shared application."""

import http.client
import json
import os
import re
import secrets
from http.cookies import SimpleCookie
from uuid import uuid4

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password
from app.preflight_permissions import run_checks


def main():
    assert re.fullmatch(
        r"donut-cd-[0-9a-f]{16}", os.environ.get("DONUT_CD_VALIDATION", "")
    )
    settings = Settings()
    assert settings.environment == "production"
    origin = settings.allowed_origins[0]
    engine = make_engine(settings)
    report, code = run_checks(engine.url)
    assert code == 0 and report["database"]["role"] == "donut_runtime"
    factory = make_session_factory(engine)
    team_id, user_id = uuid4(), uuid4()
    password = secrets.token_hex(32)
    username = "cd-" + uuid4().hex

    def request(method, path, body=None, headers=None):
        connection = http.client.HTTPConnection("web", 8080, timeout=10)
        try:
            connection.request(
                method,
                path,
                json.dumps(body) if body is not None else None,
                {"Content-Type": "application/json", **(headers or {})},
            )
            response = connection.getresponse()
            content = response.read()
            return response.status, response.getheaders(), content
        finally:
            connection.close()

    with factory() as db:
        db.add(OperationsTeam(id=team_id, name="CD-" + str(team_id)))
        db.flush()
        db.add(
            User(
                id=user_id,
                username=username,
                display_name="Disposable CD account",
                password_hash=hash_password(password),
                operations_team_id=team_id,
            )
        )
        db.flush()
        db.add(UserCapability(user_id=user_id, capability="operations"))
        db.commit()
    try:
        status, _, html = request("GET", "/")
        assert status == 200 and b'id="root"' in html
        assets = re.findall(rb'(?:src|href)="(/assets/[^\"]+)"', html)
        assert assets, "Frontend must reference its compiled assets"
        for asset in assets:
            status, headers, content = request("GET", asset.decode())
            assert (
                status == 200 and content and not content.startswith(b"<!doctype html")
            )
            if asset.endswith(b".js"):
                assert "javascript" in dict(headers)["Content-Type"]
        assert request("GET", "/assets/does-not-exist.js")[0] == 404
        assert request("GET", "/health/live")[0] == 200
        assert request("GET", "/health/ready")[0] == 200
        assert request("GET", "/api/me")[0] == 401
        assert request("GET", "/api/email-intake?limit=25&offset=0")[0] == 401
        assert (
            request(
                "POST",
                "/api/auth/login",
                {"username": username, "password": "wrong"},
                {"Origin": origin},
            )[0]
            == 401
        )
        assert (
            request(
                "POST",
                "/api/auth/login",
                {"username": username, "password": password},
                {"Origin": "https://untrusted.invalid"},
            )[0]
            == 403
        )
        status, headers, body = request(
            "POST",
            "/api/auth/login",
            {"username": username, "password": password},
            {"Origin": origin},
        )
        assert status == 200
        assert json.loads(body)["user"]["id"] == str(user_id)
        cookies = SimpleCookie()
        for name, value in headers:
            if name.lower() == "set-cookie":
                cookies.load(value)
        session = cookies[settings.session_cookie]
        csrf = cookies[settings.csrf_cookie]
        assert session["secure"] and session["httponly"] and csrf["secure"]
        # Internal HTTP transport is only for this isolated validation network.
        # Explicit cookies let us verify production Secure flags without disabling them.
        cookie = f"{session.key}={session.value}; {csrf.key}={csrf.value}"
        status, _, body = request("GET", "/api/me", headers={"Cookie": cookie})
        assert status == 200 and json.loads(body)["capabilities"] == ["operations"]
        status, _, body = request(
            "GET", "/api/email-intake?limit=25&offset=0", headers={"Cookie": cookie}
        )
        assert status == 200 and json.loads(body) == [], "Inbox must not redirect"
        status, _, body = request(
            "GET", "/api/email-intake/configuration", headers={"Cookie": cookie}
        )
        assert status == 200 and isinstance(json.loads(body)["mock_enabled"], bool)
        write_headers = {
            "Origin": origin,
            "Cookie": cookie,
            "X-CSRF-Token": csrf.value,
            "Idempotency-Key": str(uuid4()),
        }
        payload = {
            "subject": "Disposable CD case",
            "description": "Production role validation",
            "approved_hours": "20.00",
            "agreed_rate": "300.00",
            "work_start_date": "2026-02-01",
            "work_end_date": "2026-02-28",
        }
        status, _, body = request("POST", "/api/cases", payload, write_headers)
        assert status == 201
        case = json.loads(body)
        status, _, replay = request("POST", "/api/cases", payload, write_headers)
        assert status == 200 and json.loads(replay)["id"] == case["id"]
        status, _, body = request(
            "GET", f"/api/cases/{case['id']}/history", headers={"Cookie": cookie}
        )
        assert status == 200 and len(json.loads(body)) == 1
        status, _, body = request(
            "POST",
            f"/api/cases/{case['id']}/calculations",
            {"expected_version": case["version"]},
            write_headers,
        )
        assert status == 201
        calculation = json.loads(body)
        assert calculation["amounts"] == {
            "agreed_amount": "6000.00",
            "base_ea": "4000.00",
            "above_ea": "2000.00",
        }
        status, _, body = request(
            "GET",
            f"/api/cases/{case['id']}/calculations",
            headers={"Cookie": cookie},
        )
        history = json.loads(body)
        assert status == 200 and len(history) == 1
        assert history[0]["calculation_version"] == calculation["calculation_version"]
        assert history[0]["amounts"] == calculation["amounts"]
        status, _, body = request(
            "POST",
            f"/api/cases/{case['id']}/comments",
            {"body": "Disposable CD comment"},
            write_headers,
        )
        assert status == 201 and json.loads(body)["body"] == "Disposable CD comment"
        assert (
            request(
                "POST",
                "/api/auth/logout",
                headers={"Origin": origin, "Cookie": cookie},
            )[0]
            == 403
        )
        assert (
            request(
                "POST",
                "/api/auth/logout",
                headers={
                    "Origin": origin,
                    "Cookie": cookie,
                    "X-CSRF-Token": csrf.value,
                },
            )[0]
            == 204
        )
        assert request("GET", "/api/me", headers={"Cookie": cookie})[0] == 401
        print(
            "frontend/assets, restricted DB role, cases/calculation history/comments, "
            "email inbox/configuration without redirects, auth and CSRF: passed"
        )
    finally:
        # Append-only audit rows remain until CD removes this entire disposable DB.
        engine.dispose()


if __name__ == "__main__":
    main()
