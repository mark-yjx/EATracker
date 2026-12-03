"""EA-57: migration 0022 adds the soft-delete marker and back-fills paid_at.

No existing Case becomes deprecated. `paid_at` comes only from a recorded move
into Paid (the latest one); without such an event it stays unknown.
"""

import json
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import DateTime, Uuid, bindparam, text
from test_cases_migration import _seed_existing_case, _sql, database_at

from alembic import command

BEFORE, AFTER = "0021_case_deprecator_capability", "0022_case_deprecation"
T1 = datetime(2026, 9, 1, 2, 0, tzinfo=UTC)
CASE = (
    "INSERT INTO cases (id, payment_id, operations_team_id, subject, description, stage, "
    "owner_user_id, source, created_by_user_id, created_at, updated_at, version) "
    "VALUES (:case, :payment, :team, 'Synthetic', 'Synthetic', :stage, :user, "
    "'manual_entry', :user, :now, :now, 1)"
)
EVENT = (
    "INSERT INTO audit_events (id, entity_kind, entity_id, event_type, actor_user_id, "
    "operations_team_id, occurred_at, before_values, after_values) "
    "VALUES (:id, 'case', :entity, 'case.stage_changed', :user, :team, :at, :before, :after)"
)


def _typed(statement: str):
    types = {
        "id": Uuid(),
        "team": Uuid(),
        "user": Uuid(),
        "now": DateTime(timezone=True),
        "at": DateTime(timezone=True),
    }
    names = [name for name in types if f":{name}" in statement]
    return text(statement).bindparams(*(bindparam(name, type_=types[name]) for name in names))


def _move(connection, team, user, case_id, old, new, at):
    connection.execute(
        _typed(EVENT),
        {
            "id": uuid4(),
            "entity": str(case_id),
            "user": user,
            "team": team,
            "at": at,
            "before": json.dumps({"stage": old}),
            "after": json.dumps({"stage": new}),
        },
    )


def _utc(value):
    if isinstance(value, str):
        value = datetime.fromisoformat(value)
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def test_existing_cases_are_not_deprecated_and_paid_at_comes_from_history(tmp_path):
    with database_at(tmp_path, BEFORE) as (engine, migrate):
        team, user = _seed_existing_case(engine)  # Case 1, Approved
        with engine.begin() as connection:
            for case_id, stage in ((2, "Paid"), (3, "Reconciled"), (4, "Paid")):
                connection.execute(
                    _typed(CASE),
                    {
                        "case": case_id,
                        "payment": f"AEA-2026-00000{case_id}",
                        "team": team,
                        "user": user,
                        "stage": stage,
                        "now": T1,
                    },
                )
            # Case 2 was paid, corrected back, then paid again: the latest move wins.
            _move(connection, team, user, 2, "Payroll Processing", "Paid", T1)
            _move(connection, team, user, 2, "Paid", "Payroll Processing", T1 + timedelta(days=1))
            _move(connection, team, user, 2, "Payroll Processing", "Paid", T1 + timedelta(days=2))
            # Case 3 was paid and later reconciled: still the move into Paid.
            _move(connection, team, user, 3, "Payroll Processing", "Paid", T1 + timedelta(hours=5))
            _move(connection, team, user, 3, "Paid", "Reconciled", T1 + timedelta(days=3))
            # Case 4 has no recorded transition into Paid.

        migrate(command.upgrade, AFTER)

        with engine.connect() as connection:
            rows = {
                row.id: row
                for row in connection.execute(
                    text("SELECT id, deprecated_at, deprecated_by_user_id, paid_at FROM cases")
                )
            }
        assert all(row.deprecated_at is None for row in rows.values())
        assert all(row.deprecated_by_user_id is None for row in rows.values())
        assert rows[1].paid_at is None  # not paid
        assert _utc(rows[2].paid_at) == T1 + timedelta(days=2)
        assert _utc(rows[3].paid_at) == T1 + timedelta(hours=5)
        assert rows[4].paid_at is None  # unknown, never guessed

        migrate(command.downgrade, BEFORE)
        migrate(command.upgrade, AFTER)


def test_downgrade_is_refused_while_a_case_is_deprecated(tmp_path):
    with database_at(tmp_path, AFTER) as (engine, migrate):
        _team, user = _seed_existing_case(engine)
        with engine.begin() as connection:
            connection.execute(
                _sql("UPDATE cases SET deprecated_at = :now, deprecated_by_user_id = :user"),
                {"now": T1, "user": user},
            )
        with pytest.raises(RuntimeError, match="deprecated"):
            migrate(command.downgrade, BEFORE)
