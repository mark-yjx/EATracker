"""Explicit local development account creation. Never resets an existing account."""

import argparse
import getpass
import re

from sqlalchemy import select

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.accounts.locking import lock_account_changes
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password
from app.modules.auth.models import AuthSession  # noqa: F401


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--username", required=True)
    parser.add_argument("--display-name", required=True)
    parser.add_argument("--team")
    parser.add_argument(
        "--capability",
        choices=[
            "operations",
            "account_admin",
            "ea_rule_admin",
            "case_supervisor",
            "case_deprecator",
        ],
        action="append",
        required=True,
    )
    args = parser.parse_args()
    settings = Settings()
    if settings.environment != "development":
        parser.error("Account provisioning is available only in the development environment")
    if not re.fullmatch(r"[a-zA-Z0-9._-]{1,120}", args.username):
        parser.error("Use a username of 1–120 letters, numbers, dots, underscores or hyphens")
    if not args.display_name.strip() or len(args.display_name) > 160:
        parser.error("Display name must contain 1–160 characters")
    if "operations" in args.capability and not args.team:
        parser.error("Operations capability requires --team")
    if args.team and (not args.team.strip() or len(args.team) > 120):
        parser.error("Team name must contain 1–120 characters")
    password = getpass.getpass("New synthetic account password: ")
    confirmation = getpass.getpass("Confirm password: ")
    if password != confirmation or not 12 <= len(password) <= 1024:
        parser.error("Passwords must match and contain 12–1024 characters")
    engine = make_engine(settings)
    try:
        with make_session_factory(engine)() as db:
            lock_account_changes(db)
            if db.scalar(select(User.id).where(User.username == args.username)):
                parser.error("Account already exists; no account was changed")
            team = None
            if args.team:
                team = db.scalar(select(OperationsTeam).where(OperationsTeam.name == args.team))
                if team is None:
                    team = OperationsTeam(name=args.team)
                    db.add(team)
                    db.flush()
            user = User(
                username=args.username,
                display_name=args.display_name,
                password_hash=hash_password(password),
                operations_team_id=team.id if team else None,
            )
            db.add(user)
            db.flush()
            db.add_all(
                UserCapability(user_id=user.id, capability=value) for value in set(args.capability)
            )
            db.commit()
        print("Development account created. Credentials were not printed or written to a file.")
    finally:
        engine.dispose()


if __name__ == "__main__":  # pragma: no cover
    main()
