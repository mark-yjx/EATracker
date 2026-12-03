from uuid import uuid4

import pytest
from sqlalchemy import text
from test_cases_migration import _sql, database_at

from alembic import command


def test_payroll_contact_migrates_existing_rules_and_protects_configured_contact(tmp_path):
    before, after = "0034_policy_evidence_bulletins", "0035_payroll_escalation_contact"
    with database_at(tmp_path, before) as (engine, migrate):
        team = {"id": uuid4()}
        with engine.begin() as db:
            db.execute(_sql("INSERT INTO operations_teams (id, name) VALUES (:id, 'Trial')"), team)
            db.execute(
                _sql(
                    "INSERT INTO payroll_settings (operations_team_id, warning_days, version) "
                    "VALUES (:id, 0, 7)"
                ),
                team,
            )
        migrate(command.upgrade, after)
        with engine.begin() as db:
            assert db.execute(
                text("SELECT warning_days, version, escalation_contact FROM payroll_settings")
            ).one() == (0, 7, None)
            db.execute(text("UPDATE payroll_settings SET escalation_contact = 'Duty desk'"))
        with pytest.raises(RuntimeError, match="Retain configured"):
            migrate(command.downgrade, before)
        with engine.begin() as db:
            assert db.scalar(text("SELECT escalation_contact FROM payroll_settings")) == "Duty desk"
            db.execute(text("UPDATE payroll_settings SET escalation_contact = NULL"))
        migrate(command.downgrade, before)
        with engine.begin() as db:
            assert db.execute(text("SELECT warning_days, version FROM payroll_settings")).one() == (
                0,
                7,
            )
