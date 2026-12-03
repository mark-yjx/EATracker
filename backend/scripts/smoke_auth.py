"""Verify a local running API with a disposable synthetic account; print no credentials."""

import argparse
import secrets
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
from sqlalchemy import delete

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password
from app.modules.auth.models import AuthSession


def check(condition: bool, message: str) -> None:
    if not condition:
        raise RuntimeError(message)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://localhost:8000")
    args = parser.parse_args()
    parts = urlsplit(args.url)
    if parts.scheme != "http" or parts.hostname not in {"localhost", "127.0.0.1"} or parts.path:
        parser.error("This smoke test supports only a local development HTTP origin")
    settings = Settings()
    if settings.environment != "development":
        parser.error("This smoke test supports only the development environment")
    engine = make_engine(settings)
    factory = make_session_factory(engine)
    user_id, team_id = uuid4(), uuid4()
    username, password = "smoke-" + uuid4().hex, secrets.token_urlsafe(32)
    with factory() as db:
        db.add(OperationsTeam(id=team_id, name="Smoke-" + str(team_id)))
        db.flush()
        db.add(
            User(
                id=user_id,
                username=username,
                display_name="Disposable smoke account",
                password_hash=hash_password(password),
                operations_team_id=team_id,
            )
        )
        db.flush()
        db.add(UserCapability(user_id=user_id, capability="operations"))
        db.commit()
    try:
        with httpx.Client(base_url=args.url, timeout=10, trust_env=False) as client:
            for path in ("/health/live", "/health/ready"):
                response = client.get(path)
                check(response.status_code == 200, f"{path}: {response.status_code}")
                print(f"GET {path}: 200")
            check(client.get("/api/me").status_code == 401, "Unauthenticated access was accepted")
            print("GET /api/me before login: 401")
            payload = {"username": username, "password": password}
            response = client.post("/api/auth/login", json=payload, headers={"Origin": args.url})
            check(response.status_code == 200, f"login: {response.status_code}")
            check(response.json()["user"]["id"] == str(user_id), "Incorrect server identity")
            check("HttpOnly" in response.headers.get_list("set-cookie")[0], "Missing HttpOnly")
            token = client.cookies[settings.session_cookie]
            print("POST /api/auth/login: 200; HttpOnly session established")
            check(
                client.get("/api/me").json()["capabilities"] == ["operations"],
                "Incorrect capabilities",
            )
            print("GET /api/me after login: 200; server identity verified")
            headers = {"Origin": args.url, "X-CSRF-Token": client.cookies[settings.csrf_cookie]}
            check(
                client.post("/api/auth/logout", headers=headers).status_code == 204, "Logout failed"
            )
            print("POST /api/auth/logout: 204")
            client.cookies.clear()
            response = client.get(
                "/api/me", headers={"Cookie": f"{settings.session_cookie}={token}"}
            )
            check(response.status_code == 401, "Revoked session was accepted")
            print("GET /api/me with revoked session: 401")
    finally:
        with factory() as db:
            db.execute(delete(AuthSession).where(AuthSession.user_id == user_id))
            db.execute(delete(UserCapability).where(UserCapability.user_id == user_id))
            db.execute(delete(User).where(User.id == user_id))
            db.execute(delete(OperationsTeam).where(OperationsTeam.id == team_id))
            db.commit()
        engine.dispose()
        print("Disposable smoke records removed; existing records preserved.")


if __name__ == "__main__":
    main()
