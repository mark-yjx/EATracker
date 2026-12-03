"""Historical evidence, audit chains and append-only protection survive the new head."""

from uuid import uuid4

import pytest
from sqlalchemy import MetaData, select, text
from sqlalchemy.exc import DBAPIError
from test_cases_migration import NOW, _seed_existing_case, database_at

from alembic import command
from app.db.session import make_session_factory
from app.modules.audit import service as audit
from app.modules.audit.chain import verify_chain
from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.cases.models import CaseBlocker
from app.modules.payments.models import ReconciliationInvestigationEntry
from app.security.principal import Principal


def test_upgrade_keeps_existing_evidence_history_and_foreign_keys(tmp_path):
    with database_at(tmp_path, "0017_difference_review") as (engine, migrate):
        team, user = _seed_existing_case(engine)
        factory = make_session_factory(engine)
        metadata = MetaData()
        metadata.reflect(engine)

        def uid(value):
            return value.hex if engine.dialect.name == "sqlite" else value

        source_id, run_id, entry_id = (uuid4() for _ in range(3))
        with engine.begin() as connection:
            connection.execute(
                metadata.tables["actual_payment_imports"]
                .insert()
                .values(
                    id=uid(source_id),
                    operations_team_id=uid(team),
                    source_name="Historical synthetic source",
                    source_reference="old-source",
                    source_kind="synthetic",
                    amount_basis="above_ea_supplement",
                    coverage_status="unknown",
                    idempotency_key="old-source",
                    request_sha256="a" * 64,
                    created_by_user_id=uid(user),
                    created_at=NOW,
                )
            )
            connection.execute(
                metadata.tables["calculation_results"]
                .insert()
                .values(
                    id=1,
                    case_id=1,
                    calculation_version=1,
                    case_version=3,
                    formula_version="old",
                    formula_expression="old synthetic calculation",
                    rounding_mode="ROUND_HALF_UP",
                    rounding_scale=2,
                    calculation_steps=[],
                    validation_status="invalid",
                    validation_issues=[],
                    calculated_by_user_id=uid(user),
                    calculated_at=NOW,
                )
            )
            connection.execute(
                metadata.tables["case_reconciliation_runs"]
                .insert()
                .values(
                    id=uid(run_id),
                    operations_team_id=uid(team),
                    case_id=1,
                    run_version=1,
                    case_version=3,
                    calculation_result_id=1,
                    calculation_version=1,
                    source_import_id=uid(source_id),
                    match_rule_version="old",
                    expected_basis="above_ea_supplement",
                    variance_formula="actual - expected",
                    match_status="unknown",
                    coverage_status="unknown",
                    idempotency_key="old-run",
                    request_sha256="b" * 64,
                    created_by_user_id=uid(user),
                    created_at=NOW,
                )
            )
            connection.execute(
                metadata.tables["reconciliation_investigation_entries"]
                .insert()
                .values(
                    id=uid(entry_id),
                    operations_team_id=uid(team),
                    case_id=1,
                    version=1,
                    submission_id="old-acceptance",
                    run_id=uid(run_id),
                    run_version=1,
                    status="accepted_difference",
                    note="Historical Operations acceptance",
                    evidence_reference="Historical source reference",
                    request_sha256="c" * 64,
                    actor_user_id=uid(user),
                    created_at=NOW,
                )
            )
            connection.execute(
                metadata.tables["case_blockers"]
                .update()
                .where(metadata.tables["case_blockers"].c.id == 1)
                .values(
                    resolved_at=NOW,
                    resolved_by_user_id=uid(user),
                    resolution_note="Legacy explanation",
                )
            )
        with factory() as db:
            audit.append_event(
                db,
                Principal(user, team, frozenset({"operations"})),
                lambda: NOW,
                entity_kind="case",
                entity_id="1",
                event_type="case.blocker_resolved",
                before_values={"version": 2, "resolved": False},
                after_values={"version": 3, "resolved": True, "blocker_id": 1},
                reason="Historical explanation",
                operations_team_id=team,
            )
            db.commit()
            old_hashes = list(
                db.execute(select(AuditChainEntry.sequence, AuditChainEntry.event_hash))
            )
            old_events = list(
                db.execute(select(AuditEvent.id, AuditEvent.before_values, AuditEvent.after_values))
            )
            old_entries = list(
                db.execute(
                    select(
                        ReconciliationInvestigationEntry.id, ReconciliationInvestigationEntry.note
                    )
                )
            )
            assert verify_chain(db)[0]
        migrate(command.upgrade, "head")
        with factory() as db:
            assert (
                list(db.execute(select(AuditChainEntry.sequence, AuditChainEntry.event_hash)))
                == old_hashes
            )
            assert (
                list(
                    db.execute(
                        select(AuditEvent.id, AuditEvent.before_values, AuditEvent.after_values)
                    )
                )
                == old_events
            )
            assert (
                list(
                    db.execute(
                        select(
                            ReconciliationInvestigationEntry.id,
                            ReconciliationInvestigationEntry.note,
                        )
                    )
                )
                == old_entries
            )
            legacy = db.get(ReconciliationInvestigationEntry, entry_id)
            assert legacy.status == "accepted_difference" and legacy.review_of_id is None
            assert legacy.note_format == "plain"
            old_blocker = db.get(CaseBlocker, 1)
            assert old_blocker.resolution_note == "Legacy explanation"
            assert old_blocker.resolution_entries == []
            assert verify_chain(db)[0]
            if engine.dialect.name == "sqlite":
                assert db.execute(text("PRAGMA foreign_key_check")).all() == []
        for operation in (
            "DELETE FROM audit_events",
            "UPDATE audit_events SET id = id",
            "DELETE FROM audit_chain_entries",
            "UPDATE audit_chain_entries SET sequence = sequence",
            "DELETE FROM reconciliation_investigation_entries",
            "UPDATE reconciliation_investigation_entries SET id = id",
        ):
            with pytest.raises(DBAPIError), engine.begin() as connection:
                connection.execute(text(operation))
        with pytest.raises(RuntimeError, match="preserved"):
            migrate(command.downgrade, "0017_difference_review")
        with factory() as db:
            assert verify_chain(db)[0]
