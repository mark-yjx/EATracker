"""Both previously published migration branches converge without losing data."""

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import column, inspect, table, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session
from test_case_imports_migration import INSERT_REFERENCE
from test_cases_migration import NOW, _case_row, _seed_existing_case, _sql, database_at

from alembic import command
from app.modules.audit.chain import verify_chain
from app.modules.calculations.models import CalculationResult


def _seed_calculation(engine, user):
    with Session(engine) as db:
        db.add(
            CalculationResult(
                case_id=1,
                calculation_version=1,
                case_version=3,
                approved_hours=Decimal("20.00"),
                agreed_rate=Decimal("300.01"),
                work_start_date=date(2026, 2, 1),
                work_end_date=date(2026, 2, 28),
                rule_version_id=1,
                rule_version="EXISTING-SYNTHETIC",
                ea_rate=Decimal("45.0000"),
                rule_effective_from=date(2026, 1, 1),
                rule_effective_to=date(2026, 12, 31),
                rule_business_validation_status="demonstrator",
                agreed_amount=Decimal("6000.20"),
                base_ea=Decimal("900.00"),
                above_ea=Decimal("5100.20"),
                formula_version="above-ea-v1",
                formula_expression="agreed_hours * agreed_rate",
                rounding_mode="ROUND_HALF_UP",
                rounding_scale=2,
                calculation_steps=[],
                validation_status="valid",
                validation_issues=[],
                calculated_by_user_id=user,
                calculated_at=NOW,
            )
        )
        db.commit()


@pytest.mark.parametrize(
    "existing",
    ["0009_comment_reactions", "0010_case_imports", "0011_ea_rule_lifecycle", "both"],
)
def test_existing_branch_upgrade_preserves_cases_rules_audit_and_references(tmp_path, existing):
    with database_at(tmp_path, "0009_comment_reactions") as (engine, migrate):
        team, user = _seed_existing_case(engine)
        before = _case_row(engine)
        event_id = uuid4()
        with engine.begin() as connection:
            connection.execute(
                _sql(
                    "INSERT INTO audit_events (id, entity_kind, entity_id, event_type, "
                    "actor_user_id, operations_team_id, occurred_at, before_values, "
                    "after_values, reason) VALUES (:id, 'case', '1', 'case.updated', "
                    ":user, :team, :now, '{}', '{}', 'Existing audit evidence')"
                ),
                {"id": event_id, "user": user, "team": team, "now": NOW},
            )
            connection.execute(
                _sql(
                    "INSERT INTO calculation_rule_versions (id, version, ea_rate, "
                    "effective_from, effective_to, business_validation_status, created_at) "
                    "VALUES (1, 'EXISTING-SYNTHETIC', 45, '2026-01-01', '2026-12-31', "
                    "'demonstrator', :now)"
                ),
                {"now": NOW},
            )
        _seed_calculation(engine, user)
        with engine.connect() as connection:
            calculation_before = connection.execute(text("SELECT * FROM calculation_results")).all()
            events_before = connection.execute(text("SELECT * FROM audit_events")).all()
        if existing in {"0010_case_imports", "both"}:
            migrate(command.upgrade, "0010_case_imports")
            with engine.begin() as connection:
                connection.execute(
                    _sql(INSERT_REFERENCE),
                    {"n": 1, "team": team, "reference": "PAY-EXISTING", "case_id": 1, "now": NOW},
                )
        if existing in {"0011_ea_rule_lifecycle", "both"}:
            migrate(command.upgrade, "0011_ea_rule_lifecycle")
        chain_before = None
        if "audit_chain_entries" in inspect(engine).get_table_names():
            with engine.connect() as connection:
                chain_before = connection.execute(
                    text("SELECT sequence, event_hash FROM audit_chain_entries")
                ).all()
        # The merge revision itself; later revisions build on it (checked at the end).
        migrate(command.upgrade, "0012_merge_imports_ea")
        assert _case_row(engine) == before
        with engine.connect() as connection:
            assert connection.execute(
                text("SELECT version_num FROM alembic_version")
            ).scalars().all() == ["0012_merge_imports_ea"]
            assert (
                connection.scalar(text("SELECT version FROM calculation_rule_versions WHERE id=1"))
                == "EXISTING-SYNTHETIC"
            )
            saved_calculation = connection.execute(
                text(
                    "SELECT calculation_version, rule_version, agreed_amount, base_ea, above_ea "
                    "FROM calculation_results WHERE case_id=1"
                )
            ).one()
            assert saved_calculation[:2] == (1, "EXISTING-SYNTHETIC")
            # SQLite deliberately stores exact amounts as text; PostgreSQL uses NUMERIC.
            assert tuple(Decimal(value) for value in saved_calculation[2:]) == (
                Decimal("6000.20"),
                Decimal("900.00"),
                Decimal("5100.20"),
            )
            assert (
                connection.execute(text("SELECT * FROM calculation_results")).all()
                == calculation_before
            )
            assert connection.execute(text("SELECT * FROM audit_events")).all() == events_before
            assert connection.scalar(text("SELECT count(*) FROM audit_events")) == 1
            assert connection.scalar(text("SELECT count(*) FROM audit_chain_entries")) == 1
            if chain_before is not None:
                assert (
                    connection.execute(
                        text("SELECT sequence, event_hash FROM audit_chain_entries")
                    ).all()
                    == chain_before
                )
            if existing in {"0010_case_imports", "both"}:
                assert (
                    connection.scalar(
                        text("SELECT payment_reference FROM case_import_references WHERE id=1")
                    )
                    == "PAY-EXISTING"
                )
        with Session(engine) as db:
            assert verify_chain(db) == (True, None)
        migrate(command.upgrade, "head")
        migrate(lambda config, _: command.check(config), None)
        assert _case_row(engine) == before
        with engine.connect() as connection:
            assert (
                connection.execute(text("SELECT * FROM calculation_results")).all()
                == calculation_before
            )
            assert connection.execute(text("SELECT * FROM audit_events")).all() == events_before
            if engine.dialect.name == "sqlite":
                assert connection.exec_driver_sql("PRAGMA foreign_keys").scalar() == 1
                assert connection.exec_driver_sql("PRAGMA defer_foreign_keys").scalar() == 0
                assert connection.exec_driver_sql("PRAGMA foreign_key_check").all() == []
        with Session(engine) as db:
            assert verify_chain(db) == (True, None)
        for table_name in ("calculation_results", "calculation_rule_versions", "audit_events"):
            protected = table(table_name, column("id"))
            for operation in (protected.update().values(id=protected.c.id), protected.delete()):
                with pytest.raises(DBAPIError, match="append-only"), engine.begin() as connection:
                    connection.execute(operation)
