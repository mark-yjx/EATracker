"""Provision/move one disposable account for real payment-selection identity checks."""

import argparse
import os

from sqlalchemy import select

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password
from scripts.seed_cf08_staff import allowed_test_database

USERNAME = "ci-cf08-payment-identity"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("team", choices=["primary", "foreign"])
    args = parser.parse_args()
    settings = Settings()
    engine = make_engine(settings)
    try:
        if not allowed_test_database(
            settings.environment, engine.url, ci=os.environ.get("CI") == "true"
        ):
            raise SystemExit("Identity fixture requires isolated test/donut_e2e")
        password = os.environ.get("PHASE3_PASSWORD")
        if not password or len(password) < 12:
            raise SystemExit("An explicit synthetic PHASE3_PASSWORD is required")
        with make_session_factory(engine)() as db:
            team_name = (
                "Disposable browser CI team"
                if args.team == "primary"
                else "Disposable foreign browser team"
            )
            team = db.scalar(select(OperationsTeam).where(OperationsTeam.name == team_name))
            if team is None:
                raise SystemExit("Run seed_e2e first")
            user = db.scalar(select(User).where(User.username == USERNAME).with_for_update())
            if user is None:
                user = User(
                    username=USERNAME,
                    display_name="Disposable payment identity check",
                    password_hash=hash_password(password),
                    operations_team_id=team.id,
                )
                db.add(user)
                db.flush()
                db.add(UserCapability(user_id=user.id, capability="operations"))
            else:
                capabilities = set(
                    db.scalars(
                        select(UserCapability.capability).where(UserCapability.user_id == user.id)
                    )
                )
                if capabilities != {"operations"} or not user.active:
                    raise SystemExit(
                        "Unexpected identity fixture permissions/status; refusing to change it"
                    )
                user.operations_team_id = team.id
                user.version += 1
            db.commit()
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
