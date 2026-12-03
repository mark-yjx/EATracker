"""EA-66: real policy writes must retain attributable, atomic history."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Barrier

import pytest
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session
from test_cases_migration import _seed_existing_case, database_at
from test_late_payment_follow_up import configure

from alembic import command
from app.modules.audit.chain import verify_chain
from app.modules.audit.models import AuditChainEntry, AuditEvent, CheckpointOutbox
from app.modules.audit.service import append_event
from app.modules.cases import late_payment
from app.modules.cases.models import LatePaymentPolicy
from app.security.principal import Principal


def counts(runtime):
    with runtime["factory"]() as db:
        return tuple(
            db.scalar(select(func.count()).select_from(model))
            for model in (LatePaymentPolicy, AuditEvent, AuditChainEntry, CheckpointOutbox)
        )


def test_policy_versions_record_old_and_new_values_actor_and_chain(admin, runtime):
    for version, days in enumerate([3, 5, 3]):
        response = configure(admin, days, version, reason=f"Confirmed decision {version + 1}")
        assert response.status_code == 200, response.text
        runtime["clock"].advance(1)
    with runtime["factory"]() as db:
        policies = db.scalars(select(LatePaymentPolicy).order_by(LatePaymentPolicy.version)).all()
        events = db.scalars(
            select(AuditEvent)
            .where(AuditEvent.entity_kind == "late_policy")
            .order_by(AuditEvent.occurred_at)
        ).all()
        assert [row.follow_up_after_days for row in policies] == [3, 5, 3]
        assert [row.before_values["version"] for row in events] == [0, 1, 2]
        assert [row.before_values["follow_up_after_days"] for row in events] == [None, 3, 5]
        assert [row.after_values["follow_up_after_days"] for row in events] == [3, 5, 3]
        for index, event in enumerate(events):
            assert event.actor_user_id == runtime["users"]["admin"]
            assert event.operations_team_id is None
            assert event.entity_id == str(index + 1)
            assert event.reason == f"Confirmed decision {index + 1}"
            assert event.after_values["updated_by_user_id"] == str(event.actor_user_id)
            entry = db.scalar(
                select(AuditChainEntry).where(AuditChainEntry.audit_event_id == event.id)
            )
            assert entry is not None
            assert (
                db.scalar(
                    select(CheckpointOutbox).where(
                        CheckpointOutbox.chain_sequence == entry.sequence
                    )
                )
                is not None
            )
        assert verify_chain(db) == (True, None)


def test_audit_failure_rolls_back_policy_event_chain_and_outbox(admin, runtime, monkeypatch):
    before = counts(runtime)
    original = late_payment.append_event

    def fail_after_append(*args, **kwargs):
        original(*args, **kwargs)
        raise RuntimeError("Synthetic failure after all audit writes")

    monkeypatch.setattr(late_payment, "append_event", fail_after_append)
    with pytest.raises(RuntimeError, match="Synthetic failure"):
        configure(admin, 3)
    assert counts(runtime) == before
    assert admin.get("/api/late-payment-policy").json()["version"] == 0


def test_read_or_rejected_write_does_not_append_policy_history(admin, ops_a, sign_in, runtime):
    supervisor = sign_in("supervisor")
    before = counts(runtime)
    assert configure(ops_a, 3).status_code == 403
    assert configure(supervisor, 3).status_code == 403
    assert admin.get("/api/late-payment-policy").status_code == 200
    assert ops_a.get("/api/late-payment-policy/history").json() == []
    assert counts(runtime) == before
    assert configure(admin, 3).status_code == 200
    saved = counts(runtime)
    assert configure(admin, 5).status_code == 409
    assert configure(admin, 3, version=1).status_code == 409
    assert counts(runtime) == saved


@pytest.mark.parametrize("operation", ["update", "delete", "truncate"])
def test_database_rejects_history_mutation_even_with_table_privileges(admin, runtime, operation):
    if operation == "truncate" and runtime["engine"].dialect.name != "postgresql":
        pytest.skip("SQLite has no TRUNCATE; PostgreSQL verifies this protection.")
    assert configure(admin, 3).status_code == 200
    statement = {
        "update": update(LatePaymentPolicy).values(follow_up_after_days=99),
        "delete": delete(LatePaymentPolicy),
        "truncate": text("TRUNCATE late_payment_policies"),
    }[operation]
    with runtime["factory"]() as db:
        with pytest.raises(DBAPIError):
            db.execute(statement)
            db.commit()
        db.rollback()
        assert db.get(LatePaymentPolicy, 1).follow_up_after_days == 3


def test_postgres_concurrent_policy_changes_leave_one_version_and_one_audit(
    admin, sign_in, runtime
):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Concurrent policy locking requires PostgreSQL.")
    second = sign_in("admin")
    barrier = Barrier(2)
    before = counts(runtime)

    def change(api, days):
        barrier.wait(timeout=10)
        return configure(api, days)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(change, admin, 3)
        other = pool.submit(change, second, 5)
        responses = [first.result(), other.result()]
    assert sorted(response.status_code for response in responses) == [200, 409]
    assert counts(runtime) == tuple(value + 1 for value in before)


def test_migration_preserves_legacy_policy_and_existing_audit_chain(tmp_path):
    with database_at(tmp_path, "0031_payment_source_reviews") as (engine, migrate):
        team_id, actor_id = _seed_existing_case(engine)
        now = datetime(2026, 10, 7, tzinfo=UTC)
        with Session(engine) as db:
            # Seed the old schema, without columns introduced by later ORM mappings.
            db.execute(
                text(
                    "INSERT INTO late_payment_policies "
                    "(version, follow_up_after_days, day_basis, decision_reference, reason, "
                    "changed_by_user_id, created_at) VALUES "
                    "(1, 3, 'sydney_calendar_days', 'Legacy decision', "
                    "'Legacy reason', :actor, :now)"
                ),
                {"actor": actor_id.hex, "now": now},
            )
            append_event(
                db,
                Principal(actor_id, team_id, frozenset({"operations"})),
                lambda: now,
                entity_kind="case",
                entity_id="1",
                event_type="case.updated",
                operations_team_id=team_id,
                before_values={"subject": "Earlier title"},
                after_values={"subject": "Existing case"},
            )
            db.commit()
        with engine.connect() as connection:
            before_policy = connection.execute(text("SELECT * FROM late_payment_policies")).all()
            before_chain = connection.execute(text("SELECT * FROM audit_chain_entries")).all()
        migrate(command.upgrade, "0032_policy_history_protection")
        with engine.connect() as connection:
            assert (
                connection.execute(text("SELECT * FROM late_payment_policies")).all()
                == before_policy
            )
            assert (
                connection.execute(text("SELECT * FROM audit_chain_entries")).all() == before_chain
            )
            assert connection.scalar(text("SELECT count(*) FROM audit_events")) == 1
        with Session(engine) as db:
            assert verify_chain(db) == (True, None)
            with pytest.raises(DBAPIError):
                db.execute(update(LatePaymentPolicy).values(reason="replace legacy reason"))
            db.rollback()
        migrate(command.upgrade, "0033_policy_publication")
        with engine.connect() as connection:
            # New metadata is NULL; every original value and chained byte is retained.
            rows = connection.execute(text("SELECT * FROM late_payment_policies")).all()
            assert [tuple(row[:-1]) for row in rows] == [tuple(row) for row in before_policy]
            assert all(row[-1] is None for row in rows)
            assert (
                connection.execute(text("SELECT * FROM audit_chain_entries")).all() == before_chain
            )
        with Session(engine) as db:
            assert verify_chain(db) == (True, None)
