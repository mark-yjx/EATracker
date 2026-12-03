"""Cross-module intake evidence; these do not certify full A01–A30 acceptance."""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from copy import deepcopy
from pathlib import Path
from threading import Barrier

import pytest
from sqlalchemy import event
from sqlalchemy.engine import make_url
from test_case_import_confirm import confirm
from test_case_imports import upload

from app.modules.audit.models import AuditEvent
from app.modules.cases.models import Case
from app.modules.payments.models import ActualPayment, ActualPaymentImport

FIXTURES = Path(__file__).parent / "fixtures" / "phase3"


@pytest.fixture(autouse=True)
def isolated_database_only():
    url = os.environ.get("TEST_DATABASE_URL")
    if url:
        parsed = make_url(url)
        if (
            parsed.get_backend_name() != "postgresql"
            or parsed.host not in {"localhost", "127.0.0.1", "::1", "postgres"}
            or not (
                (parsed.database or "").endswith(("_test", "_ci")) or parsed.database == "donut_e2e"
            )
        ):
            pytest.fail("Phase 3 requires a local PostgreSQL database ending in _test or _ci")


def payment_payload():
    return json.loads((FIXTURES / "payments.json").read_text(encoding="utf-8"))


def import_payments(api, data, key):
    response = api.post("/api/actual-payment-imports", json=data, headers={"Idempotency-Key": key})
    assert response.status_code == 201, response.text
    return response.json()


def test_a01_request_preview_does_not_create_payment_or_case(ops_a, count_rows):
    response = upload(ops_a, (FIXTURES / "requests.csv").read_bytes(), "phase3-requests.csv")
    assert response.status_code == 201, response.text
    batch = response.json()
    assert batch["counts"]["ready"] == 3
    assert count_rows(Case) == count_rows(ActualPayment) == 0
    saved = confirm(ops_a, batch)
    assert saved.status_code == 200, saved.text
    assert count_rows(Case) == 3
    assert count_rows(ActualPayment) == 0
    assert all(row["case_id"] is not None for row in saved.json()["rows"])


def test_a10_lost_import_response_retry_has_one_business_effect(ops_a, count_rows):
    data = payment_payload()
    # Discard the body as a client with an unknown outcome would; recover with the same key.
    import_payments(ops_a, data, "phase3-unknown-import")
    before = count_rows(AuditEvent)
    recovered = import_payments(ops_a, data, "phase3-unknown-import")
    again = import_payments(ops_a, data, "phase3-unknown-import")
    assert recovered == again
    assert count_rows(ActualPayment) == len(data["rows"])
    assert count_rows(ActualPaymentImport) == 1
    assert count_rows(AuditEvent) == before
    changed = deepcopy(data)
    changed["rows"][0]["amount"] = "1.00"
    conflict = ops_a.post(
        "/api/actual-payment-imports",
        json=changed,
        headers={"Idempotency-Key": "phase3-unknown-import"},
    )
    assert conflict.status_code == 409
    assert count_rows(AuditEvent) == before


def test_a11_reordered_repeat_keeps_equal_value_transactions_distinct(ops_a, count_rows):
    data = payment_payload()
    first = import_payments(ops_a, data, "phase3-original")
    by_identity = {
        row["submitted"]["external_row_id"]: row["actual_payment"]["id"] for row in first["rows"]
    }
    reordered = deepcopy(data)
    reordered["rows"].reverse()
    repeated = import_payments(ops_a, reordered, "phase3-reordered")
    assert all(row["outcome"] == "duplicate" for row in repeated["rows"])
    assert {
        row["submitted"]["external_row_id"]: row["actual_payment"]["id"] for row in repeated["rows"]
    } == by_identity
    assert by_identity["equal-1"] != by_identity["equal-2"]
    assert count_rows(ActualPayment) == len(data["rows"])


def test_a12_conflicting_source_retains_original_and_creates_no_case(ops_a, count_rows):
    data = payment_payload()
    first = import_payments(ops_a, data, "phase3-source")
    changed = deepcopy(data)
    changed["rows"][0]["amount"] = "3500.00"
    result = import_payments(ops_a, changed, "phase3-source-conflict")
    row = result["rows"][0]
    assert row["outcome"] == "conflict"
    assert row["actual_payment"] == first["rows"][0]["actual_payment"]
    assert row["submitted"]["amount"] == "3500.00"
    assert count_rows(ActualPayment) == len(data["rows"])
    assert count_rows(Case) == 0


def test_a14_source_access_shared_with_teammate_but_not_other_team_or_admin(
    ops_a, ops_b, foreign_ops, admin
):
    result = import_payments(ops_a, payment_payload(), "phase3-access")
    url = f"/api/actual-payment-imports/{result['id']}"
    assert ops_b.get(url).status_code == 200
    assert foreign_ops.get(url).status_code == 404
    assert admin.get(url).status_code == 403


def test_a05_unknown_amount_is_retained_without_becoming_zero_or_paid(ops_a, count_rows):
    data = payment_payload()
    data["coverage_status"] = "partial"
    data["amount_basis"] = "unknown"
    data["rows"] = [{**data["rows"][0], "amount": None, "currency": None}]
    result = import_payments(ops_a, data, "phase3-unknown")
    assert result["coverage_status"] == "partial"
    assert result["amount_basis"] == "unknown"
    assert result["rows"][0]["actual_payment"]["amount"] is None
    assert result["rows"][0]["actual_payment"]["currency"] is None
    assert count_rows(Case) == 0


def test_invalid_group_leaves_no_payment_import_or_audit_effect(ops_a, count_rows):
    data = payment_payload()
    data["rows"][-1]["paid_at"] = "not-a-date"
    before = count_rows(AuditEvent)
    response = ops_a.post(
        "/api/actual-payment-imports",
        json=data,
        headers={"Idempotency-Key": "phase3-invalid-group"},
    )
    assert response.status_code == 422
    assert count_rows(ActualPayment) == count_rows(ActualPaymentImport) == 0
    assert count_rows(AuditEvent) == before


def test_a11_concurrent_imports_use_independent_postgres_connections(
    runtime, ops_a, ops_b, count_rows
):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("PostgreSQL required; SQLite is not concurrency evidence")
    barrier = Barrier(2)
    worker = ContextVar("phase3_request", default=None)

    def observe_checkout(connection, record, proxy):
        state = worker.get()
        if state is not None:
            state["pids"].add(connection.info.backend_pid)
            if not state["synchronized"]:
                state["synchronized"] = True
                barrier.wait(timeout=10)

    def send(item):
        api, key = item
        state = {"synchronized": False, "pids": set()}
        token = worker.set(state)
        try:
            result = import_payments(api, payment_payload(), key)
            return state["pids"], result
        finally:
            worker.reset(token)

    event.listen(runtime["engine"], "checkout", observe_checkout)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(send, [(ops_a, "race-a"), (ops_b, "race-b")]))
    finally:
        event.remove(runtime["engine"], "checkout", observe_checkout)
    assert results[0][0] and results[1][0]
    assert len(results[0][0] | results[1][0]) >= 2
    assert count_rows(ActualPayment) == len(payment_payload()["rows"])
    ids = [{row["actual_payment"]["id"] for row in result["rows"]} for _, result in results]
    assert ids[0] == ids[1]
