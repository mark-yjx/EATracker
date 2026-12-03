"""Seed staff-profile replicas only in the disposable loopback/CI browser database.

These are local test identities, not provisioned staff access to a hosted demo.
The ordinary staff preparation tool remains the deployment operator's entrypoint.
"""

import json
import os

from sqlalchemy.engine import URL

from app.core.config import Settings
from app.db.session import make_engine
from scripts.prepare_multi_user_demo import seed_accounts
from scripts.prepare_staff_e2e_accounts import profiles


def allowed_test_database(environment: str, url: URL, *, ci: bool) -> bool:
    return (
        environment == "test"
        and url.database == "donut_e2e"
        and (url.host in {"localhost", "127.0.0.1"} or (ci and url.host == "postgres"))
    )


def main():
    settings = Settings()
    engine = make_engine(settings)
    if not allowed_test_database(
        settings.environment, engine.url, ci=os.environ.get("CI") == "true"
    ):
        engine.dispose()
        raise SystemExit("CF08 staff replicas require isolated loopback/CI test/donut_e2e")
    password = os.environ.get("CF08_STAFF_PASSWORD")
    if not password:
        raise SystemExit(
            "Set an explicit synthetic CF08_STAFF_PASSWORD; never use staff credentials"
        )
    try:
        users = seed_accounts(
            engine,
            lambda _: password,
            profiles=profiles("Disposable browser CI team"),
            require_existing_teams=True,
        )
        print(
            json.dumps(
                {
                    "scope": "local_test_replicas",
                    "hosted_staff_created": False,
                    "accounts": [
                        {"username": u.username, "capabilities": sorted(u.capabilities)}
                        for u in users.values()
                    ],
                },
                indent=2,
            )
        )
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
