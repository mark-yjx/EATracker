from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest
from conftest import csrf_headers, login
from fastapi import Depends
from pydantic import BaseModel, ConfigDict
from sqlalchemy import delete, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.core.dependencies import get_db, get_operations_principal
from app.core.errors import ApiError
from app.modules.accounts.models import OperationsTeam, User
from app.modules.audit.chain import verify_chain
from app.modules.audit.models import AuditChainEntry, AuditEvent, CheckpointOutbox
from app.modules.audit.permissions import verify_history_writer
from app.modules.audit.service import append_event, list_events
from app.security.principal import Principal


def principal(runtime, name="ops-a"):
    return Principal(
        runtime["users"][name],
        None if name == "admin" else runtime["team_id"],
        frozenset({"account_admin" if name == "admin" else "operations"}),
    )


def append(db, runtime, **overrides):
    arguments = dict(
        entity_kind="case",
        entity_id="synthetic-case-1",
        event_type="case.updated",
        operations_team_id=runtime["team_id"],
        before_values={"stage": "draft", "version": 1},
        after_values={"stage": "review", "version": 2},
    )
    arguments.update(overrides)
    return append_event(db, principal(runtime), runtime["clock"], **arguments)


def test_history_has_trusted_actor_time_decimal_and_detached_snapshot(runtime):
    before = {"agreed_rate": Decimal("12.00"), "version": 1}
    with runtime["factory"]() as db:
        output = append(
            db,
            runtime,
            before_values=before,
            after_values={"agreed_rate": Decimal("13.50"), "version": 2},
            reason="Correct rate",
        )
        db.commit()
        before["agreed_rate"] = Decimal("999.99")
        events = list_events(
            db,
            principal(runtime),
            entity_kind="case",
            entity_id="synthetic-case-1",
            operations_team_id=runtime["team_id"],
        )
        assert len(events) == 1
        assert events[0].actor_user_id == runtime["users"]["ops-a"]
        assert events[0].occurred_at == runtime["clock"]()
        assert events[0].before_values["agreed_rate"] == "12.00"
        assert events[0].after_values["agreed_rate"] == "13.50"
        assert events[0].id == output.id
        entries = db.scalars(select(AuditChainEntry)).all()
        outbox = db.scalars(select(CheckpointOutbox)).all()
        assert len(entries) == len(outbox) == 1
        assert entries[0].audit_event_id == output.id
        assert entries[0].sequence == outbox[0].chain_sequence == 1
        assert outbox[0].status == "pending"
        assert verify_chain(db) == (True, None)


def test_snapshot_datetime_is_normalized_to_utc_and_rejects_naive_values(runtime):
    local = datetime(2026, 10, 7, 11, 0, tzinfo=timezone(timedelta(hours=11)))
    with runtime["factory"]() as db:
        event = append(
            db,
            runtime,
            before_values={"resolved_at": None},
            after_values={"resolved_at": local},
        )
        assert event.after_values["resolved_at"] == "2026-10-07T00:00:00.000000+00:00"
        with pytest.raises(ValueError, match="timezone-aware"):
            append(
                db,
                runtime,
                entity_id="naive-time-probe",
                before_values={"resolved_at": None},
                after_values={"resolved_at": datetime(2026, 10, 7)},
            )
        db.rollback()


def test_chain_rejects_audit_row_mismatch(runtime):
    with runtime["factory"]() as db:
        output = append(db, runtime)
        db.commit()
        # Simulate owner-level tampering, which the ordinary runtime role cannot do.
        if db.bind is not None and db.bind.dialect.name == "postgresql":
            db.execute(text("DROP TRIGGER audit_no_mutation ON audit_events"))
        else:
            db.execute(text("DROP TRIGGER audit_no_update"))
        db.execute(
            text("UPDATE audit_events SET reason = 'tampered' WHERE id = :id"),
            {"id": output.id.hex},
        )
        db.commit()
        db.expire_all()
        assert verify_chain(db) == (False, 1)


def test_correction_appends_and_preserves_original_event(runtime):
    with runtime["factory"]() as db:
        first = append(db, runtime)
        runtime["clock"].advance(1)
        second = append(
            db,
            runtime,
            before_values={"stage": "review", "version": 2},
            after_values={"stage": "draft", "version": 3},
        )
        db.commit()
        events = list_events(
            db,
            principal(runtime, "ops-b"),
            entity_kind="case",
            entity_id="synthetic-case-1",
            operations_team_id=runtime["team_id"],
        )
        assert [event.id for event in events] == [first.id, second.id]
        assert events[0].after_values == {"stage": "review", "version": 2}


@pytest.mark.parametrize("operation", ["orm-update", "orm-delete", "sql-update", "sql-delete"])
def test_database_rejects_history_mutation(runtime, operation):
    with runtime["factory"]() as db:
        event_id = append(db, runtime).id
        db.commit()
        with pytest.raises(DBAPIError):
            if operation == "orm-update":
                db.execute(update(AuditEvent).values(reason="rewritten"))
            elif operation == "orm-delete":
                db.execute(delete(AuditEvent))
            elif operation == "sql-update":
                db.execute(text("UPDATE audit_events SET reason = 'rewritten'"))
            else:
                db.execute(text("DELETE FROM audit_events"))
            db.commit()
        db.rollback()
        assert db.get(AuditEvent, event_id).reason is None


def test_business_write_and_history_rollback_together(runtime):
    with runtime["factory"]() as db:
        user = db.get(User, runtime["users"]["ops-a"])
        original = user.display_name
        user.display_name = "transaction probe"
        append(db, runtime)
        db.rollback()
    with runtime["factory"]() as db:
        assert db.get(User, runtime["users"]["ops-a"]).display_name == original
        assert db.scalars(select(AuditEvent)).all() == []


def test_audit_insert_failure_rolls_back_business_change(runtime):
    with runtime["factory"]() as db:
        user = db.get(User, runtime["users"]["ops-a"])
        user.display_name = "must not persist"
        nonexistent_actor = Principal(uuid4(), runtime["team_id"], frozenset({"operations"}))
        with pytest.raises(IntegrityError):
            append_event(
                db,
                nonexistent_actor,
                runtime["clock"],
                entity_kind="case",
                entity_id="probe",
                event_type="case.updated",
                operations_team_id=runtime["team_id"],
                before_values={"version": 1},
                after_values={"version": 2},
            )
        db.rollback()
    with runtime["factory"]() as db:
        assert db.get(User, runtime["users"]["ops-a"]).display_name == "ops-a"
        assert db.scalars(select(AuditEvent)).all() == []


def test_later_business_constraint_failure_also_rolls_back_audit(runtime):
    with runtime["factory"]() as db:
        append(db, runtime)
        db.add(OperationsTeam(name="Synthetic Operations"))
        with pytest.raises(IntegrityError):
            db.commit()
        db.rollback()
    with runtime["factory"]() as db:
        assert db.scalars(select(AuditEvent)).all() == []


@pytest.mark.parametrize("key", ["password", "password_hash", "token", "csrf", "actor_user_id"])
def test_snapshots_reject_secrets_and_client_attribution(runtime, key):
    with runtime["factory"]() as db:
        with pytest.raises(ValueError, match="unsupported fields"):
            append(db, runtime, after_values={key: "unsafe"})
        assert db.scalars(select(AuditEvent)).all() == []


@pytest.mark.parametrize("after", [{"approved_hours": Decimal("12.0")}, {"version": 2}])
def test_critical_change_requires_reason_before_audit_insert(runtime, after):
    with runtime["factory"]() as db:
        with pytest.raises(ApiError) as raised:
            append(
                db,
                runtime,
                before_values={"approved_hours": Decimal("10.0")},
                after_values=after,
                reason="  ",
            )
        assert raised.value.status == 422
        assert db.scalars(select(AuditEvent)).all() == []


def test_admin_history_is_separate_from_case_history(runtime):
    with runtime["factory"]() as db:
        with pytest.raises(ApiError) as denied:
            list_events(
                db,
                principal(runtime, "admin"),
                entity_kind="case",
                entity_id="probe",
                operations_team_id=runtime["team_id"],
            )
        assert denied.value.status == 403
        append_event(
            db,
            principal(runtime, "admin"),
            runtime["clock"],
            entity_kind="account",
            entity_id=str(runtime["users"]["ops-a"]),
            event_type="account.disabled",
            before_values={"active": True},
            after_values={"active": False},
            reason="Synthetic deactivation",
        )
        db.commit()
        with pytest.raises(ApiError):
            list_events(db, principal(runtime), entity_kind="account", entity_id="probe")
        events = list_events(
            db,
            principal(runtime, "admin"),
            entity_kind="account",
            entity_id=str(runtime["users"]["ops-a"]),
        )
        assert events[0].actor_user_id == runtime["users"]["admin"]


def test_foreign_team_history_is_not_revealed(runtime):
    with runtime["factory"]() as db:
        with pytest.raises(ApiError) as denied:
            list_events(
                db,
                principal(runtime),
                entity_kind="case",
                entity_id="probe",
                operations_team_id=uuid4(),
            )
        assert denied.value.status == 404


def test_timestamp_cannot_be_naive(runtime):
    with runtime["factory"]() as db:
        with pytest.raises(ValueError, match="timezone-aware"):
            append_event(
                db,
                principal(runtime),
                lambda: datetime(2026, 10, 7),
                entity_kind="case",
                entity_id="probe",
                event_type="case.created",
                before_values={},
                after_values={"version": 1},
                operations_team_id=runtime["team_id"],
            )


def test_authenticated_api_passes_server_principal_to_transaction(client, runtime):
    class ProbeChange(BaseModel):
        model_config = ConfigDict(extra="forbid")
        stage: str

    @runtime["app"].post("/test/audit-probe")
    def probe(data: ProbeChange, actor=Depends(get_operations_principal), db=Depends(get_db)):
        result = append_event(
            db,
            actor,
            runtime["clock"],
            entity_kind="case",
            entity_id="probe",
            event_type="case.updated",
            operations_team_id=runtime["team_id"],
            before_values={"stage": "draft"},
            after_values={"stage": data.stage},
        )
        db.commit()
        return result

    assert client.post("/test/audit-probe", json={"stage": "review"}).status_code == 401
    login(client)
    assert client.post("/test/audit-probe", json={"stage": "review"}).status_code == 403
    headers = csrf_headers(client)
    forged = client.post(
        "/test/audit-probe",
        headers=headers,
        json={"stage": "review", "actor_user_id": str(runtime["users"]["admin"])},
    )
    assert forged.status_code == 422
    response = client.post("/test/audit-probe", headers=headers, json={"stage": "review"})
    assert response.status_code == 200
    assert response.json()["actor_user_id"] == str(runtime["users"]["ops-a"])
    assert response.json()["occurred_at"] == runtime["clock"]().isoformat().replace("+00:00", "Z")


def test_postgresql_writer_privileges_and_truncate_guard(runtime):
    engine = runtime["engine"]
    if engine.dialect.name != "postgresql":
        pytest.skip("Actual role grants and TRUNCATE require PostgreSQL.")
    with runtime["factory"]() as db:
        event = append(db, runtime)
        db.commit()
    role = "donut_audit_test_" + uuid4().hex
    with engine.begin() as connection:
        schema = connection.scalar(text("SELECT current_schema()"))
        connection.execute(text(f'CREATE ROLE "{role}" NOLOGIN'))
        connection.execute(text(f'GRANT USAGE ON SCHEMA "{schema}" TO "{role}"'))
        grants = Path(__file__).parents[1] / "sql" / "audit-writer-grants.sql"
        connection.exec_driver_sql(grants.read_text().replace(':"runtime_role"', f'"{role}"'))
        checkpoint_grants = Path(__file__).parents[1] / "sql" / "checkpoint-writer-grants.sql"
        connection.exec_driver_sql(
            checkpoint_grants.read_text().replace(':"runtime_role"', f'"{role}"')
        )
    try:
        with engine.connect() as connection:
            with pytest.raises(ValueError, match="non-owner"):
                verify_history_writer(connection)
            connection.rollback()
            connection.execute(text(f'SET LOCAL ROLE "{role}"'))
            verify_history_writer(connection)
            # The real restricted role can append without UPDATE/DELETE grants.
            connection.execute(
                text(
                    "INSERT INTO audit_events SELECT :new_id, entity_kind, entity_id, "
                    "event_type, actor_user_id, operations_team_id, occurred_at, "
                    "before_values, after_values, reason FROM audit_events WHERE id = :event_id"
                ),
                {"new_id": uuid4(), "event_id": event.id},
            )
            connection.commit()
            for sql in (
                "UPDATE audit_events SET reason = 'no'",
                "DELETE FROM audit_events",
                "TRUNCATE audit_events",
            ):
                connection.execute(text(f'SET LOCAL ROLE "{role}"'))
                with pytest.raises(DBAPIError):
                    connection.execute(text(sql))
                connection.rollback()
            with pytest.raises(DBAPIError):
                connection.execute(text("TRUNCATE audit_events"))
            connection.rollback()
            # Inherited/column-level UPDATE grants cannot pass the role check.
            connection.execute(text(f'GRANT UPDATE (reason) ON audit_events TO "{role}"'))
            connection.commit()
            connection.execute(text(f'SET LOCAL ROLE "{role}"'))
            with pytest.raises(ValueError, match="non-owner"):
                verify_history_writer(connection)
            connection.rollback()
            connection.exec_driver_sql(grants.read_text().replace(':"runtime_role"', f'"{role}"'))
            connection.commit()
            connection.execute(text(f'SET LOCAL ROLE "{role}"'))
            verify_history_writer(connection)
            connection.rollback()
    finally:
        with engine.begin() as connection:
            connection.execute(text(f'REVOKE UPDATE (reason) ON audit_events FROM "{role}"'))
            connection.execute(text(f'REVOKE ALL ON audit_events FROM "{role}"'))
            connection.execute(
                text(
                    f"REVOKE ALL ON audit_chain_entries, audit_chain_metadata, "
                    f'audit_checkpoint_outbox FROM "{role}"'
                )
            )
            connection.execute(
                text(
                    f"REVOKE UPDATE (status, attempts, delivered_at, object_key, "
                    f'object_version_id, last_error_code) ON audit_checkpoint_outbox FROM "{role}"'
                )
            )
            connection.execute(text(f'REVOKE ALL ON SCHEMA "{schema}" FROM "{role}"'))
            connection.execute(text(f'DROP ROLE "{role}"'))
