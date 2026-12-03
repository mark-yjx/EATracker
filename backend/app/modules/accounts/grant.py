"""Grant one capability to one existing account (development and maintainer use).

    uv run python -m app.modules.accounts.grant --username demo-ops --capability case_supervisor

Grants are explicit: the command changes exactly the named account, never
removes a capability, and does nothing if the account already has it. It runs
under the same account-change guard as the account administration API. It is
available only in the development environment; on the shared Demo a maintainer
runs it on purpose, for the account the team names.
"""

import argparse

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.accounts.locking import lock_account_changes
from app.modules.accounts.models import User, UserCapability
from app.modules.auth.models import AuthSession  # noqa: F401

CAPABILITIES = (
    "operations",
    "account_admin",
    "ea_rule_admin",
    "case_supervisor",
    "case_deprecator",
)


class GrantError(Exception):
    pass


def grant_capability(db: Session, username: str, capability: str) -> bool:
    """Grant and commit. Returns False when the account already had the capability."""
    if capability not in CAPABILITIES:
        raise GrantError("Unknown capability; nothing was changed")
    lock_account_changes(db)
    user = db.scalar(select(User).where(User.username == username).with_for_update())
    if user is None:
        db.rollback()
        raise GrantError("Account not found; nothing was changed")
    if capability == "operations" and user.operations_team_id is None:
        db.rollback()
        raise GrantError("Operations access needs a team; nothing was changed")
    exists = db.scalar(
        select(UserCapability.user_id).where(
            UserCapability.user_id == user.id, UserCapability.capability == capability
        )
    )
    if exists:
        db.rollback()
        return False
    db.add(UserCapability(user_id=user.id, capability=capability))
    db.commit()
    return True


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--username", required=True)
    parser.add_argument("--capability", required=True, choices=CAPABILITIES)
    args = parser.parse_args()
    settings = Settings()
    if settings.environment != "development":
        parser.error("Capability grants are available only in the development environment")
    engine = make_engine(settings)
    try:
        with make_session_factory(engine)() as db:
            try:
                granted = grant_capability(db, args.username, args.capability)
            except GrantError as error:
                parser.error(str(error))
        print("Capability granted." if granted else "The account already has this capability.")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
