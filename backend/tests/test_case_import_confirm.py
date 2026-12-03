"""S2-06: real authenticated confirmation, atomicity, provenance and competing imports."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event, local
from time import monotonic, sleep
from uuid import UUID

import pytest
from alembic.config import Config
from case_helpers import error_of, fetch, history
from sqlalchemy import event, func, select, text
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session
from test_case_imports import csv_of, rows_by_number, upload
from test_cases_migration import _case_row, _seed_existing_case, database_at

from alembic import command
from app.modules.accounts.models import User, UserCapability
from app.modules.audit.chain import verify_chain
from app.modules.audit.checkpoints import deliver_pending, verify_checkpoint_history
from app.modules.audit.models import AuditChainEntry, AuditEvent, CheckpointOutbox
from app.modules.auth.adapters.postgres_session_store import PostgresSessionStore
from app.modules.cases import service as cases
from app.modules.cases.models import Case, IdempotencyKey, PaymentIdSequence
from app.modules.imports import service
from app.modules.imports.models import CaseImportBatch, CaseImportReference, CaseImportRow


def preview(api, *lines):
    response = upload(api, csv_of(*lines))
    assert response.status_code == 201, response.text
    return response.json()


def confirm(api, batch, *, excluded=(), choices=(), **kwargs):
    return api.post(
        f"/api/case-imports/{batch['id']}/confirm",
        json={
            "preview_version": batch["preview_version"],
            "excluded_row_ids": list(excluded),
            "group_choices": list(choices),
        },
        **kwargs,
    )


def read(api, batch):
    return api.get(f"/api/case-imports/{batch['id']}")


def assert_no_creation(count_rows, runtime, batch):
    for model in (
        Case,
        AuditEvent,
        AuditChainEntry,
        CheckpointOutbox,
        CaseImportReference,
        PaymentIdSequence,
        IdempotencyKey,
    ):
        assert count_rows(model) == 0, model
    with runtime["factory"]() as db:
        stored = db.get(CaseImportBatch, UUID(batch["id"]))
        assert (stored.status, stored.confirmed_by_user_id, stored.confirmed_at) == (
            "previewed",
            None,
            None,
        )
        assert all(row.case_id is None for row in db.scalars(select(CaseImportRow)))


def test_confirmation_creates_only_ready_rows_with_actual_confirmer_and_source_trace(
    ops_a,
    ops_b,
    runtime,
    count_rows,
):
    batch = preview(
        ops_a,
        "P-2, Delivery , Day 1 ,SOW-1,8,300.5",
        "P-2,Delivery,Day 1,SOW-1,8.00,300.50",  # duplicate
        "P-2,Delivery,Day 1,SOW-1,10,300.50",  # conflict
        "P-3,,Missing subject,SOW-1,,",  # invalid
        "P-1,Marking,Term 3,SOW-1,0,",  # separate obligation, same engagement
    )
    runtime["clock"].advance(10)
    group = batch["conflict_groups"][0]
    response = confirm(
        ops_b,
        batch,
        choices=[{"group_id": group["group_id"], "row_id": batch["rows"][0]["row_id"]}],
    )
    assert response.status_code == 200, response.text
    saved = response.json()
    assert saved["status"] == "confirmed"
    assert saved["created_by_user_id"] == ops_a.user_id
    assert saved["confirmed_by_user_id"] == ops_b.user_id
    assert saved["confirmed_at"] == "2026-10-07T00:00:10Z"
    assert saved["counts"] == batch["counts"]
    result = saved["result"]
    assert {k: result[k] for k in ("created", "skipped", "rejected", "updated")} == {
        "created": 2,
        "skipped": 2,
        "rejected": 1,
        "updated": 0,
    }
    assert [row["row_number"] for row in result["cases"]] == [2, 6]
    assert (count_rows(Case), count_rows(AuditEvent), count_rows(CaseImportReference)) == (2, 2, 2)
    assert count_rows(IdempotencyKey) == 0  # batch identity is shared across users
    before_rows, after_rows = rows_by_number(batch), rows_by_number(saved)
    for number, row in after_rows.items():
        assert {k: v for k, v in row.items() if k != "case_id"} == {
            k: v for k, v in before_rows[number].items() if k != "case_id"
        }
        if row["case_id"] is None:
            assert row["case_id"] is None
            continue
        case = fetch(ops_a, row["case_id"])
        assert {field: case[field] for field in row["values"] if field != "payment_reference"} == {
            field: value for field, value in row["values"].items() if field != "payment_reference"
        }
        assert (case["stage"], case["source"], case["version"]) == ("Requested", "csv_import", 1)
        assert case["owner_user_id"] == case["created_by_user_id"] == ops_b.user_id
        assert case["created_at"] == case["updated_at"] == saved["confirmed_at"]
        (created,) = history(ops_a, case["id"])
        assert created["actor_user_id"] == ops_b.user_id
        assert created["event_type"] == "case.created"
        assert created["details"] == {
            "source": "csv_import",
            "import_id": batch["id"],
            "import_row_number": number,
            "import_row_id": row["row_id"],
            "payment_reference": row["payment_reference"],
            "file_format": "csv",
            "canonical_version": 2,
        }
        with runtime["factory"]() as db:
            key = db.scalar(
                select(CaseImportReference).where(CaseImportReference.case_id == case["id"])
            )
            stored_row = db.get(CaseImportRow, key.import_row_id)
            assert key.operations_team_id == runtime["team_id"]
            assert key.content_sha256 == stored_row.content_sha256
            assert key.snapshot == stored_row.canonical
            assert key.canonical_version == stored_row.canonical_version == 2
            assert (stored_row.batch_id, stored_row.row_number) == (UUID(batch["id"]), number)
    assert read(ops_a, batch).json() == read(ops_b, batch).json() == saved
    assert count_rows(AuditChainEntry) == count_rows(CheckpointOutbox) == 2
    with runtime["factory"]() as db:
        assert verify_chain(db) == (True, None)
    if runtime["settings"].checkpoint_storage_mode == "moto":
        assert deliver_pending(runtime["factory"], runtime["settings"]) == 2
        with runtime["factory"]() as db:
            report = verify_checkpoint_history(db, runtime["settings"])
            assert report["status"] == "anchored"
            assert report["entry_count"] == 2


def test_retries_and_result_reads_replay_original_confirmation_even_after_expiry(
    ops_a,
    ops_b,
    runtime,
    sign_in,
    count_rows,
):
    batch = preview(ops_a, "P,S,D,,,")
    first = confirm(ops_b, batch).json()
    runtime["clock"].advance(10)
    assert confirm(ops_a, batch).json() == first
    runtime["clock"].advance(24 * 3600)
    fresh_session = sign_in("ops-a")
    assert read(fresh_session, batch).json() == first
    assert confirm(fresh_session, batch).json() == first
    assert (count_rows(Case), count_rows(CaseImportReference), count_rows(AuditEvent)) == (1, 1, 1)


def test_new_batch_skips_normalised_duplicates_rejects_conflicts_and_never_updates(
    ops_a,
    ops_b,
    count_rows,
):
    first = preview(ops_a, "P,S,D,SOW,20,300")
    existing = confirm(ops_a, first).json()["result"]["cases"][0]["case_id"]
    before_case, before_history = fetch(ops_a, existing), history(ops_a, existing)
    second = preview(
        ops_b,
        "P, S ,D,SOW,20.00,300.00",
        "P,S,D,SOW,21,300",
        "Q,S,D,SOW,20,300",
        "R,S,D,SOW,20,300",
    )
    assert [r["status"] for r in second["rows"]] == ["duplicate", "conflict", "ready", "ready"]
    saved = confirm(ops_b, second).json()
    assert saved["result"]["created"] == 2
    assert (saved["result"]["skipped"], saved["result"]["rejected"]) == (1, 1)
    assert fetch(ops_b, existing) == before_case
    assert history(ops_b, existing) == before_history
    assert (count_rows(Case), count_rows(AuditEvent), count_rows(CaseImportReference)) == (3, 3, 3)


def test_retry_and_reupload_do_not_revert_later_case_edits(ops_a, ops_b, count_rows):
    batch = preview(ops_a, "P,S,D,,,")
    saved = confirm(ops_a, batch).json()
    case_id = saved["result"]["cases"][0]["case_id"]
    edited = ops_b.patch(
        f"/api/cases/{case_id}", json={"expected_version": 1, "subject": "Reviewed by Ops"}
    )
    assert edited.status_code == 200
    assert confirm(ops_b, batch).json() == saved
    repeated = preview(ops_b, "P,S,D,,,")
    assert confirm(ops_b, repeated).json()["result"]["skipped"] == 1
    assert fetch(ops_b, case_id) == edited.json()
    assert (count_rows(Case), count_rows(AuditEvent), count_rows(CaseImportReference)) == (1, 2, 1)


@pytest.mark.parametrize("changed", [False, True])
def test_new_duplicate_or_conflict_makes_entire_preview_stale(
    ops_a,
    ops_b,
    count_rows,
    changed,
):
    lines = ("A,S,D,,,", "Z,S,D,,,")
    batch = preview(ops_a, *lines)
    competitor = preview(ops_b, f"Z,S,{'changed' if changed else 'D'},,,")
    assert confirm(ops_b, competitor).status_code == 200
    response = confirm(ops_a, batch)
    assert (response.status_code, error_of(response)["code"]) == (409, "IMPORT_PREVIEW_STALE")
    assert read(ops_a, batch).json() == batch
    assert (count_rows(Case), count_rows(AuditEvent), count_rows(CaseImportReference)) == (1, 1, 1)
    # A genuinely new preview shows what changed before the user accepts it.
    refreshed = preview(ops_a, *lines)
    assert refreshed["rows"][1]["status"] == ("conflict" if changed else "duplicate")
    assert confirm(ops_a, refreshed).json()["result"]["created"] == 1
    assert count_rows(Case) == 2


def test_batch_with_no_ready_rows_returns_explicit_zero_creation_result(ops_a, count_rows):
    initial = preview(ops_a, "P,S,D,,,")
    assert confirm(ops_a, initial).status_code == 200
    batch = preview(ops_a, "P,S,D,,,", "P,S,changed,,,", "Q,,D,,,")
    result = confirm(ops_a, batch).json()["result"]
    assert {k: v for k, v in result.items() if k != "rows"} == {
        "created": 0,
        "skipped": 1,
        "rejected": 2,
        "updated": 0,
        "cases": [],
    }
    assert [row["reason"] for row in result["rows"]] == ["DUPLICATE", "CONFLICT", "INVALID"]
    assert (count_rows(Case), count_rows(AuditEvent)) == (1, 1)


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"preview_version": 0},
        {"preview_version": True},
        {"preview_version": "1"},
        {"preview_version": 1, "rows": []},
        {"preview_version": 1, "owner_user_id": "forged"},
    ],
)
def test_confirmation_rejects_forged_rows_metadata_and_invalid_version(ops_a, count_rows, payload):
    batch = preview(ops_a, "P,S,D,,,")
    r = ops_a.post(
        f"/api/case-imports/{batch['id']}/confirm",
        json={"excluded_row_ids": [], "group_choices": [], **payload},
    )
    assert (r.status_code, error_of(r)["code"]) == (422, "VALIDATION_ERROR")
    assert count_rows(Case) == 0
    assert read(ops_a, batch).json() == batch


def test_version_must_match_before_creation_and_on_replay(ops_a, count_rows):
    batch = preview(ops_a, "P,S,D,,,")
    wrong = {**batch, "preview_version": 2}
    r = confirm(ops_a, wrong)
    assert (r.status_code, error_of(r)["code"]) == (409, "IMPORT_PREVIEW_STALE")
    assert count_rows(Case) == 0
    assert confirm(ops_a, batch).status_code == 200
    r = confirm(ops_a, wrong)
    assert (r.status_code, error_of(r)["code"]) == (409, "IMPORT_PREVIEW_STALE")
    assert count_rows(Case) == 1


def test_expired_unconfirmed_batch_creates_nothing(ops_a, runtime, sign_in, count_rows):
    batch = preview(ops_a, "P,S,D,,,")
    runtime["clock"].advance(24 * 3600)
    fresh = sign_in("ops-b")
    r = confirm(fresh, batch)
    assert (r.status_code, error_of(r)["code"]) == (409, "IMPORT_EXPIRED")
    assert_no_creation(count_rows, runtime, batch)
    assert read(fresh, batch).json()["status"] == "expired"


@pytest.mark.parametrize("fault", ["audit", "result", "commit", "unrelated_integrity"])
def test_failure_rolls_back_cases_history_source_claims_and_confirmation(
    ops_a,
    runtime,
    count_rows,
    monkeypatch,
    fault,
):
    batch = preview(ops_a, "A,S,D,,,", "B,S,D,,,")

    def unavailable(*_args, **_kwargs):
        raise OperationalError("synthetic failure", None, RuntimeError("unavailable"))

    if fault in {"audit", "unrelated_integrity"}:
        append = cases.audit.append_event
        calls = 0

        def fail_second(*args, **kwargs):
            nonlocal calls
            calls += 1
            if calls == 2:
                if fault == "unrelated_integrity":
                    raise IntegrityError(
                        "synthetic failure", None, RuntimeError("other constraint")
                    )
                unavailable()
            return append(*args, **kwargs)

        monkeypatch.setattr(cases.audit, "append_event", fail_second)
    elif fault == "result":
        monkeypatch.setattr(service, "batch_out", unavailable)
    else:
        monkeypatch.setattr(Session, "commit", unavailable)
    response = confirm(ops_a, batch)
    monkeypatch.undo()
    assert (response.status_code, error_of(response)["code"]) == (503, "SERVICE_UNAVAILABLE")
    assert_no_creation(count_rows, runtime, batch)
    assert confirm(ops_a, batch).json()["result"]["created"] == 2
    assert (count_rows(Case), count_rows(AuditEvent), count_rows(CaseImportReference)) == (2, 2, 2)


def test_lost_commit_acknowledgement_is_recovered_by_read_or_retry(
    ops_a,
    ops_b,
    monkeypatch,
    count_rows,
):
    batch = preview(ops_a, "P,S,D,,,")
    commit = Session.commit

    def committed_but_connection_lost(db):
        commit(db)
        raise OperationalError("COMMIT", None, RuntimeError("acknowledgement lost"))

    monkeypatch.setattr(Session, "commit", committed_but_connection_lost)
    r = confirm(ops_b, batch)
    monkeypatch.undo()
    assert (r.status_code, error_of(r)["code"]) == (503, "SERVICE_UNAVAILABLE")
    saved = read(ops_a, batch).json()
    assert saved["status"] == "confirmed"
    assert saved["confirmed_by_user_id"] == ops_b.user_id
    assert confirm(ops_a, batch).json() == saved
    assert (count_rows(Case), count_rows(AuditEvent), count_rows(CaseImportReference)) == (1, 1, 1)


def test_confirmation_and_result_access_require_ops_and_current_team(
    ops_a,
    ops_b,
    admin,
    foreign_ops,
    client,
    runtime,
    count_rows,
):
    batch = preview(ops_a, "P,S,D,,,")
    for api, status, code in ((admin, 403, "FORBIDDEN"), (foreign_ops, 404, "NOT_FOUND")):
        r = confirm(api, batch)
        assert (r.status_code, error_of(r)["code"]) == (status, code)
        assert read(api, batch).status_code == status
    url = f"/api/case-imports/{batch['id']}/confirm"
    r = client.post(url, json={"preview_version": 1}, headers={"Origin": "http://testserver"})
    assert (r.status_code, error_of(r)["code"]) == (401, "UNAUTHENTICATED")
    r = ops_a.client.post(url, json={"preview_version": 1}, headers={"Origin": "http://testserver"})
    assert (r.status_code, error_of(r)["code"]) == (403, "CSRF_FAILED")
    r = confirm(ops_a, batch, headers={"Origin": "http://evil.test"})
    assert (r.status_code, error_of(r)["code"]) == (403, "ORIGIN_DENIED")
    missing = {**batch, "id": "00000000-0000-4000-8000-000000000000"}
    assert confirm(ops_a, missing).status_code == 404
    assert count_rows(Case) == 0
    # Combined account gains no cross-team access; its existing Ops capability allows takeover.
    with runtime["factory"]() as db:
        db.add(UserCapability(user_id=runtime["users"]["ops-b"], capability="account_admin"))
        db.commit()
    foreign_batch = preview(foreign_ops, "P,S,D,,,")
    assert confirm(ops_b, foreign_batch).status_code == 404
    assert read(ops_b, foreign_batch).status_code == 404
    saved = confirm(ops_b, batch).json()
    assert saved["confirmed_by_user_id"] == ops_b.user_id
    assert read(ops_b, batch).json() == saved
    assert confirm(foreign_ops, foreign_batch).status_code == 200  # same key, distinct team
    assert (count_rows(Case), count_rows(CaseImportReference)) == (2, 2)
    assert read(foreign_ops, batch).status_code == 404
    assert read(admin, batch).status_code == 403


def _postgres(runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locks and independent concurrent writers")


def test_two_colleagues_confirming_same_batch_get_one_identical_result(
    ops_a,
    ops_b,
    runtime,
    monkeypatch,
    count_rows,
):
    _postgres(runtime)
    batch = preview(ops_a, "A,S,D,,,", "B,S,D,,,")
    start = Barrier(2)
    load = service.load_batch

    def arrive_together(*args, **kwargs):
        start.wait(timeout=5)
        return load(*args, **kwargs)

    monkeypatch.setattr(service, "load_batch", arrive_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda api: confirm(api, batch), (ops_a, ops_b)))
    monkeypatch.undo()
    assert [r.status_code for r in responses] == [200, 200]
    assert responses[0].json() == responses[1].json()
    assert read(ops_b, batch).json() == responses[0].json()
    assert (count_rows(Case), count_rows(AuditEvent), count_rows(CaseImportReference)) == (2, 2, 2)


def test_result_read_cannot_mix_preview_state_with_concurrently_created_rows(
    ops_a,
    ops_b,
    runtime,
    monkeypatch,
):
    _postgres(runtime)
    batch = preview(ops_a, "P,S,D,,,")
    reader_paused, release_reader, writer_started = Event(), Event(), Event()
    writer_pid = []
    load_batch, load_rows = service.load_batch, service.load_rows
    role = local()

    def identify_request(db, principal, *args, **kwargs):
        role.reader = str(principal.user_id) == ops_a.user_id
        if not role.reader:
            writer_pid.append(db.scalar(select(func.pg_backend_pid())))
            writer_started.set()
        return load_batch(db, principal, *args, **kwargs)

    def pause_between_batch_and_rows(*args):
        if role.reader:
            reader_paused.set()
            assert release_reader.wait(5)
        return load_rows(*args)

    monkeypatch.setattr(service, "load_batch", identify_request)
    monkeypatch.setattr(service, "load_rows", pause_between_batch_and_rows)
    with ThreadPoolExecutor(max_workers=2) as pool:
        reader = pool.submit(read, ops_a, batch)
        try:
            assert reader_paused.wait(5)
            writer = pool.submit(confirm, ops_b, batch)
            assert writer_started.wait(5)
            deadline = monotonic() + 5
            blocked = False
            with runtime["engine"].connect() as connection:
                while monotonic() < deadline and not writer.done():
                    blocked = bool(
                        connection.scalar(
                            text("SELECT pg_blocking_pids(:pid)"), {"pid": writer_pid[0]}
                        )
                    )
                    if blocked:
                        break
                    sleep(0.01)
            assert blocked, "Confirmation must wait until the complete preview result is read"
        finally:
            release_reader.set()
        assert reader.result(timeout=5).json() == batch
        assert writer.result(timeout=5).json()["status"] == "confirmed"
    monkeypatch.undo()
    assert read(ops_b, batch).json()["result"]["created"] == 1


@pytest.mark.parametrize("exclude_first", [False, True])
def test_concurrent_different_choices_do_not_append_to_confirmed_batch(
    ops_a,
    ops_b,
    runtime,
    monkeypatch,
    count_rows,
    exclude_first,
):
    _postgres(runtime)
    batch = preview(ops_a, "P,one,D,,,", "P,two,D,,,")
    group_id = batch["conflict_groups"][0]["group_id"]
    choices = [
        [{"group_id": group_id, "row_id": None if exclude_first else batch["rows"][0]["row_id"]}],
        [{"group_id": group_id, "row_id": batch["rows"][1]["row_id"]}],
    ]
    barrier, load = Barrier(2), service.load_batch

    def arrive_together(*args, **kwargs):
        barrier.wait(timeout=5)
        return load(*args, **kwargs)

    monkeypatch.setattr(service, "load_batch", arrive_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = [
            pool.submit(confirm, api, batch, choices=choice)
            for api, choice in zip((ops_a, ops_b), choices, strict=True)
        ]
        responses = [future.result(timeout=10) for future in pending]
    monkeypatch.undo()
    assert sorted(response.status_code for response in responses) == [200, 409]
    loser = next(response for response in responses if response.status_code == 409)
    assert error_of(loser)["code"] == "IMPORT_SELECTION_CHANGED"
    saved = next(response.json() for response in responses if response.status_code == 200)
    assert read(ops_a, batch).json() == saved
    assert count_rows(Case) == count_rows(CaseImportReference) == saved["result"]["created"]


@pytest.mark.parametrize("scenario", ["same_content", "changed_content", "reverse_order"])
def test_competing_batches_have_one_atomic_winner_and_one_stale_preview(
    ops_a,
    ops_b,
    runtime,
    monkeypatch,
    count_rows,
    scenario,
):
    _postgres(runtime)
    if scenario == "reverse_order":
        a = preview(ops_a, "Z,S,D,,,", "A,S,D,,,")
        b = preview(ops_b, "A,S,D,,,", "Z,S,D,,,")
    else:
        a = preview(ops_a, "A,S,D,,,", "Z,S,D,,,")
        description = "different" if scenario == "changed_content" else "D"
        b = preview(ops_b, "B,S,D,,,", f"Z,S,{description},,,")
    # Both authenticated users must finish the initial absence check before either writes.
    # Distinct private rows ensure the losing transaction has work that must roll back.
    barrier, per_thread = Barrier(2), local()
    create = cases.create_case_in_transaction

    def first_insert_together(*args, **kwargs):
        if not getattr(per_thread, "started", False):
            per_thread.started = True
            barrier.wait(timeout=5)
        return create(*args, **kwargs)

    monkeypatch.setattr(cases, "create_case_in_transaction", first_insert_together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        pending = [pool.submit(confirm, api, batch) for api, batch in ((ops_a, a), (ops_b, b))]
        responses = [future.result(timeout=10) for future in pending]
    assert sorted(r.status_code for r in responses) == [200, 409], [r.text for r in responses]
    loser = next(i for i, r in enumerate(responses) if r.status_code == 409)
    assert error_of(responses[loser])["code"] == "IMPORT_PREVIEW_STALE"
    assert read(ops_a, (a, b)[loser]).json() == (a, b)[loser]
    assert (count_rows(Case), count_rows(AuditEvent), count_rows(CaseImportReference)) == (2, 2, 2)
    assert count_rows(PaymentIdSequence) == 2


def test_deactivation_winning_authentication_race_blocks_confirmation(
    ops_a,
    runtime,
    count_rows,
):
    _postgres(runtime)
    batch = preview(ops_a, "P,S,D,,,")
    reached = Event()

    def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
        if "FROM users" in statement and "FOR UPDATE" in statement:
            reached.set()

    with runtime["factory"]() as owner:
        user = owner.get(User, runtime["users"]["ops-a"], with_for_update=True)
        user.active = False
        owner.flush()
        PostgresSessionStore(owner).revoke_for_user(user.id, runtime["clock"]())
        event.listen(runtime["engine"], "before_cursor_execute", observe)
        try:
            with ThreadPoolExecutor(max_workers=1) as executor:
                pending = executor.submit(confirm, ops_a, batch)
                try:
                    assert reached.wait(5)
                finally:
                    owner.commit()
                assert pending.result(timeout=5).status_code == 401
        finally:
            event.remove(runtime["engine"], "before_cursor_execute", observe)
    assert_no_creation(count_rows, runtime, batch)


def test_import_migration_preserves_existing_cases_and_matches_models(tmp_path):
    with database_at(tmp_path, "0009_comment_reactions") as (engine, migrate):
        _seed_existing_case(engine)
        before = _case_row(engine)
        migrate(command.upgrade, "head")
        assert _case_row(engine) == before
        config = Config("alembic.ini")
        with engine.begin() as connection:
            for model in (CaseImportBatch, CaseImportRow, CaseImportReference):
                assert connection.scalar(select(func.count()).select_from(model)) == 0
            config.attributes["connection"] = connection
            command.check(config)


# Review of the 21 Oct client demo: the reference people track a payment by stays findable.
def test_imported_case_keeps_its_payment_reference_and_is_found_by_it(ops_a, foreign_ops):
    batch = preview(ops_a, "pay-2026-0909,Imported marking,From the tracker,SOW-9,2,100")
    result = confirm(ops_a, batch)
    assert result.status_code == 200, result.text
    case_id = rows_by_number(read(ops_a, batch).json())[2]["case_id"]

    case = fetch(ops_a, case_id)
    assert case["import_reference"] == "pay-2026-0909"  # letter case kept (Phase 3 R05)
    assert case["payment_id"] != "PAY-2026-0909"  # the canonical Payment ID is unchanged

    def found(api, q):
        return {item["id"] for item in api.get("/api/cases", params={"q": q}).json()["items"]}

    assert case_id in found(ops_a, "pay-2026-0909")
    assert case_id in found(ops_a, "2026-0909")
    listed = next(
        item
        for item in ops_a.get("/api/cases", params={"q": "PAY-2026-0909"}).json()["items"]
        if item["id"] == case_id
    )
    assert listed["import_reference"] == "pay-2026-0909"  # search ignores letter case
    assert found(foreign_ops, "PAY-2026-0909") == set()
