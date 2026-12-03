"""Add one dedicated receiving identity; preserve all existing users and business data."""

import argparse
import secrets
from pathlib import Path
from uuid import uuid4

from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.smtp_mailbox import MailboxConfig, read_config, write_config
from app.db.session import make_engine
from app.modules.accounts.locking import lock_account_changes
from app.modules.accounts.models import User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password

USERNAME = "donut-smtp-receiver"
DISPLAY_NAME = "SMTP test mailbox service"
CONFIG_PATH = Path("/run/donut-mailbox/config.json")


def provision(db: Session, team_username: str, path: Path) -> MailboxConfig:
    lock_account_changes(db)
    owner = db.scalar(select(User).where(User.username == team_username))
    if (
        owner is None
        or not owner.active
        or owner.operations_team_id is None
        or db.get(UserCapability, (owner.id, "operations")) is None
    ):
        raise ValueError("SMTP mailbox requires an existing active Operations team member")
    config = (
        read_config(path)
        if path.exists()
        else MailboxConfig(
            receiver_token=SecretStr(secrets.token_hex(32)),
            user_id=uuid4(),
            team_id=owner.operations_team_id,
            recipient="payments@donut.test",
        )
    )
    if config.team_id != owner.operations_team_id:
        raise ValueError("Refusing to move the retained SMTP mailbox to another team")
    user = db.scalar(select(User).where(User.username == USERNAME))
    if user is None:
        if db.get(User, config.user_id) is not None:
            raise ValueError("SMTP receiving identity conflicts with an existing account")
        user = User(
            id=config.user_id,
            username=USERNAME,
            display_name=DISPLAY_NAME,
            password_hash=hash_password(secrets.token_urlsafe(48)),
            operations_team_id=config.team_id,
        )
        db.add(user)
        db.flush()
        db.add(UserCapability(user_id=user.id, capability="operations"))
    elif (
        user.id != config.user_id
        or user.operations_team_id != config.team_id
        or not user.active
        or user.display_name != DISPLAY_NAME
        or set(
            db.scalars(select(UserCapability.capability).where(UserCapability.user_id == user.id))
        )
        != {"operations"}
    ):
        raise ValueError("SMTP receiving identity changed; refusing to reset an existing account")
    # Retain the generated identity before committing. A retry after a failed commit
    # recreates this same dedicated identity instead of changing delivery credentials.
    if not path.exists():
        write_config(path, config)
    db.commit()
    return config


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--team-user", required=True)
    args = parser.parse_args()
    engine = make_engine(Settings())
    try:
        with Session(engine) as db:
            provision(db, args.team_user, CONFIG_PATH)
    finally:
        engine.dispose()
    print("SMTP receiving identity and private configuration verified")


if __name__ == "__main__":
    main()
