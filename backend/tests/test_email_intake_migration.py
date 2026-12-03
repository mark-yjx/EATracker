import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session
from test_cases_migration import NOW, _case_row, _seed_existing_case, database_at

from alembic import command
from app.modules.audit.chain import verify_chain
from app.modules.audit.service import append_event
from app.modules.email_intake.models import EmailIntakeMessage
from app.security.principal import Principal


def test_upgrade_keeps_existing_case_audit_chain_and_prevents_history_downgrade(tmp_path):
    with database_at(tmp_path, "0020_case_evidence") as (engine, migrate):
        team, user = _seed_existing_case(engine)
        case_before = _case_row(engine)
        with Session(engine) as db:
            append_event(
                db,
                Principal(user, team, frozenset({"operations"})),
                lambda: NOW,
                entity_kind="case",
                entity_id="1",
                event_type="case.updated",
                before_values={"stage": "In progress"},
                after_values={"stage": "Approved"},
                operations_team_id=team,
            )
            db.commit()
        with engine.connect() as connection:
            audit_before = connection.execute(text("SELECT * FROM audit_events")).all()
            chain_before = connection.execute(text("SELECT * FROM audit_chain_entries")).all()
        migrate(command.upgrade, "0021_email_intake")
        assert _case_row(engine) == case_before
        assert {
            "email_intake_messages",
            "email_intake_parts",
            "email_intake_deliveries",
            "email_intake_previews",
        } <= set(inspect(engine).get_table_names())
        with engine.connect() as connection:
            assert connection.execute(text("SELECT * FROM audit_events")).all() == audit_before
            assert (
                connection.execute(text("SELECT * FROM audit_chain_entries")).all() == chain_before
            )
        with Session(engine) as db:
            assert verify_chain(db) == (True, None)
        with pytest.raises(DBAPIError), engine.begin() as connection:
            connection.execute(text("UPDATE audit_events SET reason = 'changed'"))
        with pytest.raises(RuntimeError, match="must be preserved"):
            migrate(command.downgrade, "0020_case_evidence")


@pytest.mark.parametrize(
    "before", ["0020_case_evidence", "0021_email_intake", "0023_import_email_format"]
)
def test_combined_head_preserves_both_existing_histories(tmp_path, before):
    with database_at(tmp_path, before) as (engine, migrate):
        team, user = _seed_existing_case(engine)
        case_before = _case_row(engine)
        with Session(engine) as db:
            append_event(
                db,
                Principal(user, team, frozenset({"operations"})),
                lambda: NOW,
                entity_kind="case",
                entity_id="1",
                event_type="case.updated",
                before_values={"stage": "Requested"},
                after_values={"stage": "Approved"},
                operations_team_id=team,
                reason="Synthetic migration evidence",
            )
            if before == "0021_email_intake":
                db.add(
                    EmailIntakeMessage(
                        operations_team_id=team,
                        received_by_user_id=user,
                        received_at=NOW,
                        recipient="intake@synthetic.example",
                        message_id="synthetic",
                        sender="synthetic",
                        subject="Retained before integration",
                        sha256="0" * 64,
                        size_bytes=9,
                        raw_content=b"Synthetic",
                        issues=[],
                    )
                )
            db.commit()
        with engine.connect() as connection:
            audit_before = connection.execute(text("SELECT * FROM audit_events")).all()
            chain_before = connection.execute(text("SELECT * FROM audit_chain_entries")).all()
        migrate(command.upgrade, "head")
        assert _case_row(engine) == case_before
        with engine.connect() as connection:
            assert connection.execute(text("SELECT version_num FROM alembic_version")).all() == [
                (ScriptDirectory.from_config(Config("alembic.ini")).get_current_head(),)
            ]
            assert connection.execute(text("SELECT * FROM audit_events")).all() == audit_before
            assert (
                connection.execute(text("SELECT * FROM audit_chain_entries")).all() == chain_before
            )
            assert connection.scalar(text("SELECT deprecated_at FROM cases WHERE id = 1")) is None
            if before == "0021_email_intake":
                assert (
                    connection.scalar(text("SELECT raw_content FROM email_intake_messages"))
                    == b"Synthetic"
                )
        with Session(engine) as db:
            assert verify_chain(db) == (True, None)
