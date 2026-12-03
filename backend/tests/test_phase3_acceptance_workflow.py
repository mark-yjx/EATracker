"""Real package 02 HTTP workflows with package 01 ledger and package 03 Archive."""

from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from decimal import Decimal
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from case_helpers import create
from sqlalchemy import event
from test_phase3_acceptance_intake import import_payments, payment_payload
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only

from app.modules.accounts.models import UserCapability
from app.modules.audit.models import AuditEvent


@pytest.fixture(autouse=True)
def workflow_available(runtime):
    if "/api/actual-payments/{payment_id}/allocation" not in runtime["app"].openapi()["paths"]:
        pytest.skip("Package 02 allocation HTTP API not integrated")


def setup_http(api):
    cases = [create(api).json() for _ in range(3)]
    imported = import_payments(api, payment_payload(), str(uuid4()))
    return cases, imported["rows"][0]["actual_payment"]["id"]


def snapshot(api, payment_id):
    response = api.get(f"/api/actual-payments/{payment_id}/allocation")
    assert response.status_code == 200, response.text
    return response.json()


def propose(api, payment_id, amounts):
    state = snapshot(api, payment_id)
    draft_id = str(uuid4())
    saved = api.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={
            "expected_version": 0,
            "operation_id": str(uuid4()),
            "fields": {
                "source_token": state["source_token"],
                "allocation_version": state["version"],
                "currency": "AUD",
                "reason": "Synthetic cross-module acceptance",
                "lines": [
                    {
                        "case_id": case_id,
                        "amount": amount,
                        "attribution": "Synthetic explicit obligation evidence",
                    }
                    for case_id, amount in amounts.items()
                ],
            },
        },
    )
    assert saved.status_code == 200, saved.text
    submitted = api.post(
        f"/api/allocation-drafts/{draft_id}/proposals",
        json={"expected_draft_version": 1, "operation_id": str(uuid4())},
    )
    assert submitted.status_code == 201, submitted.text
    return draft_id, submitted.json()["resource_id"]


def apply(api, proposal_id, operation_id=None):
    return api.post(
        f"/api/allocation-proposals/{proposal_id}/apply",
        json={"expected_event_version": 1, "operation_id": operation_id or str(uuid4())},
    )


def test_a07_a10_http_partial_confirmation_recovers_without_duplicate_effect(
    ops_a, ops_b, count_rows
):
    cases, payment_id = setup_http(ops_a)
    _, proposal_id = propose(
        ops_a, payment_id, {cases[0]["id"]: "1000.00", cases[1]["id"]: "1200.00"}
    )
    assert Decimal(snapshot(ops_b, payment_id)["remaining"]) == Decimal("3600.00")
    operation_id = str(uuid4())
    original = apply(ops_b, proposal_id, operation_id)
    assert original.status_code == 200, original.text
    before = count_rows(AuditEvent)
    recovered = ops_b.get(f"/api/allocation-operations/{operation_id}")
    assert recovered.status_code == 200, recovered.text
    assert recovered.json() == original.json()
    replay = apply(ops_b, proposal_id, operation_id)
    assert replay.status_code == 200, replay.text
    assert replay.json() == original.json()
    state = snapshot(ops_a, payment_id)
    assert state["version"] == 1
    assert Decimal(state["allocated"]) == Decimal("2200.00")
    assert Decimal(state["remaining"]) == Decimal("1400.00")
    assert count_rows(AuditEvent) == before


def test_a14_financial_resource_denies_foreign_team_and_admin_only(ops_a, foreign_ops, admin):
    cases, payment_id = setup_http(ops_a)
    draft_id, proposal_id = propose(ops_a, payment_id, {cases[0]["id"]: "1000.00"})
    for path in [
        f"/api/actual-payments/{payment_id}/allocation",
        f"/api/allocation-drafts/{draft_id}",
        f"/api/allocation-proposals/{proposal_id}",
    ]:
        assert foreign_ops.get(path).status_code == 404
        assert admin.get(path).status_code == 403
    assert apply(foreign_ops, proposal_id).status_code == 404
    assert apply(admin, proposal_id).status_code == 403
    assert snapshot(ops_a, payment_id)["version"] == 0


def test_a09_concurrent_http_confirmations_preserve_losing_private_draft(
    runtime, ops_a, ops_b, sign_in
):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("PostgreSQL required for concurrent HTTP confirmation")
    cases, payment_id = setup_http(ops_a)
    proposals = [
        propose(ops_a, payment_id, {cases[0]["id"]: "2200.00"}),
        propose(ops_b, payment_id, {cases[1]["id"]: "1800.00"}),
    ]
    barrier = Barrier(2)
    context = ContextVar("phase3_http_race", default=None)

    def checkout(connection, record, proxy):
        state = context.get()
        if state is not None and "pid" not in state:
            state["pid"] = connection.info.backend_pid
            barrier.wait(timeout=10)

    def send(item):
        index, api = item
        state = {}
        token = context.set(state)
        try:
            return index, state, apply(api, proposals[index][1])
        finally:
            context.reset(token)

    event.listen(runtime["engine"], "checkout", checkout)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(send, enumerate([ops_a, ops_b])))
    finally:
        event.remove(runtime["engine"], "checkout", checkout)
    assert results[0][1]["pid"] != results[1][1]["pid"]
    assert sorted(response.status_code for _, _, response in results) == [200, 409]
    loser = next(index for index, _, response in results if response.status_code == 409)
    loser_api = [ops_a, ops_b][loser]
    retained = loser_api.get(f"/api/allocation-drafts/{proposals[loser][0]}")
    assert retained.status_code == 200, retained.text
    assert retained.json()["version"] == 1
    fresh_session = sign_in(["ops-a", "ops-b"][loser])
    recovered = fresh_session.get(f"/api/allocation-drafts/{proposals[loser][0]}")
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["fields"] == retained.json()["fields"]
    state = snapshot(ops_a, payment_id)
    assert state["version"] == 1
    assert Decimal(state["allocated"]) in {Decimal("2200.00"), Decimal("1800.00")}
    assert Decimal(state["remaining"]) >= 0


def test_a17_archive_pauses_whole_group_until_explicit_supervisor_restore(
    runtime, ops_a, ops_b, sign_in
):
    if "/api/cases/{case_id}/archive" not in runtime["app"].openapi()["paths"]:
        pytest.skip("Package 03 Archive/Restore not integrated")
    cases, payment_id = setup_http(ops_a)
    _, proposal_id = propose(
        ops_a, payment_id, {cases[0]["id"]: "1000.00", cases[1]["id"]: "1200.00"}
    )
    target = cases[1]
    archived = ops_a.post(
        f"/api/cases/{target['id']}/archive",
        json={
            "expected_version": target["version"],
            "reason": "Synthetic Archive during pending allocation",
        },
    )
    assert archived.status_code == 200, archived.text
    blocked = apply(ops_a, proposal_id)
    assert blocked.status_code == 409, blocked.text
    assert snapshot(ops_a, payment_id)["version"] == 0
    assert ops_a.get(f"/api/allocation-proposals/{proposal_id}").status_code == 200
    with runtime["factory"]() as db:
        db.add(UserCapability(user_id=UUID(ops_b.user_id), capability="case_supervisor"))
        db.commit()
    reviewer = sign_in("ops-b")
    current = reviewer.get(f"/api/cases/{target['id']}").json()
    assert current["archived"] is True
    restored = reviewer.post(
        f"/api/cases/{target['id']}/restore",
        json={
            "expected_version": current["version"],
            "reason": "Explicit synthetic Supervisor Restore",
        },
    )
    assert restored.status_code == 200, restored.text
    approved = apply(ops_a, proposal_id)
    assert approved.status_code == 200, approved.text
    state = snapshot(ops_a, payment_id)
    assert state["version"] == 1
    assert len(state["lines"]) == 2
    assert Decimal(state["allocated"]) == Decimal("2200.00")
