"""EA-48: the case_supervisor capability is explicit and never implied.

The migration only widens the list of known capabilities; no account receives
it. The grant command adds it to one named account, idempotently.
"""

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from test_cases_migration import _seed_existing_case, _sql, database_at

from alembic import command
from app.modules.accounts.grant import GrantError, grant_capability
from app.modules.accounts.models import UserCapability

BEFORE, AFTER = "0012_merge_imports_ea", "0013_case_supervisor_capability"


def _capabilities(runtime, username):
    with runtime["factory"]() as db:
        return set(
            db.scalars(
                select(UserCapability.capability).where(
                    UserCapability.user_id == runtime["users"][username]
                )
            )
        )


def test_grant_adds_one_capability_to_one_named_account(runtime):
    with runtime["factory"]() as db:
        assert grant_capability(db, "ops-b", "case_supervisor") is True
    assert _capabilities(runtime, "ops-b") == {"operations", "case_supervisor"}
    assert _capabilities(runtime, "ops-a") == {"operations"}  # nobody else changes
    with runtime["factory"]() as db:
        assert grant_capability(db, "ops-b", "case_supervisor") is False  # idempotent
    assert _capabilities(runtime, "ops-b") == {"operations", "case_supervisor"}


@pytest.mark.parametrize(
    "username, capability, message",
    [
        ("nobody", "case_supervisor", "Account not found"),
        ("admin", "operations", "needs a team"),
        ("ops-a", "superuser", "Unknown capability"),
    ],
)
def test_grant_refuses_without_changing_anything(runtime, username, capability, message):
    with runtime["factory"]() as db, pytest.raises(GrantError, match=message):
        grant_capability(db, username, capability)
    assert _capabilities(runtime, "admin") == {"account_admin"}


INSERT = "INSERT INTO user_capabilities (user_id, capability) VALUES (:user, 'case_supervisor')"


def test_migration_adds_the_capability_without_granting_it(tmp_path):
    with database_at(tmp_path, BEFORE) as (engine, migrate):
        _team, user = _seed_existing_case(engine)
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(_sql(INSERT), {"user": user})

        migrate(command.upgrade, AFTER)

        with engine.connect() as connection:
            granted = connection.scalar(
                text("SELECT count(*) FROM user_capabilities WHERE capability = 'case_supervisor'")
            )
        assert granted == 0  # no existing account receives it
        with engine.begin() as connection:
            connection.execute(_sql(INSERT), {"user": user})
        # Removing the capability from the database is refused while it is held
        # (checked on PostgreSQL, where the DDL rolls back cleanly).
        if engine.dialect.name == "postgresql":
            with pytest.raises(IntegrityError):
                migrate(command.downgrade, BEFORE)
        with engine.begin() as connection:
            connection.execute(
                text("DELETE FROM user_capabilities WHERE capability = 'case_supervisor'")
            )
        migrate(command.downgrade, BEFORE)
