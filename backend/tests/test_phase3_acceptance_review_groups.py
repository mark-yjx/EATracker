"""Independent review outcomes, real cross-Case corrections and failed-transaction recovery."""

from decimal import Decimal
from uuid import uuid4

import pytest
from case_helpers import create
from phase3_acceptance_helpers import race_requests
from test_phase3_acceptance_extended import (
    decision,
    proposal,
    run_comparison,
    save,
    submit,
)
from test_phase3_acceptance_extended import independent_reviewers as independent_reviewers
from test_phase3_acceptance_intake import import_payments, payment_payload
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only
from test_phase3_acceptance_workflow import apply, setup_http, snapshot

from app.modules.audit.models import AuditEvent


@pytest.fixture(autouse=True)
def integrated_review_services(runtime):
    if "/api/actual-payments/{payment_id}/allocation" not in runtime["app"].openapi()["paths"]:
        pytest.skip("Requires the delivered allocation HTTP workflow")


def protected_case(runtime, reviewers):
    from test_client_feedback import accept, approve_difference
    from test_phase3_acceptance_comparison import compare

    author, _, reviewer = reviewers
    case, imported, compared = compare(author, runtime)
    requested = accept(author, case, compared, submission_id=str(uuid4()))
    assert requested.status_code == 201, requested.text
    approve_difference(reviewer, case)
    current = author.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert current["difference_reviewed"] is True
    return case, imported["rows"][0]["actual_payment"]["id"]


@pytest.mark.parametrize(
    "outcome", ["returned", "rejected_issue_remains", "rejected_original_preserved"]
)
def test_a22_all_review_outcomes_preserve_money_and_never_complete_unresolved_case(
    runtime, independent_reviewers, outcome
):
    author, _, reviewer = independent_reviewers
    case, payment_id = protected_case(runtime, independent_reviewers)
    blocker = author.post(
        f"/api/cases/{case['id']}/blockers",
        json={
            "description": (
                "Independent unresolved identity question must survive allocation review"
            ),
        },
    )
    assert blocker.status_code == 201, blocker.text
    submitted = proposal(author, payment_id, {case["id"]: "2000.00"})
    assert reviewer.get(f"/api/allocation-proposals/{submitted}").json()["requires_review"] is True
    before = snapshot(author, payment_id)
    recorded = decision(reviewer, submitted, outcome)
    assert recorded.status_code == 200, recorded.text
    state = reviewer.get(f"/api/allocation-proposals/{submitted}").json()
    assert state["status"] == outcome
    assert state["version"] == 2
    assert snapshot(author, payment_id) == before
    current = author.get(f"/api/cases/{case['id']}").json()
    assert current["stage"] == "Requested"
    assert current["is_blocked"] is True
    blocked_apply = reviewer.post(
        f"/api/allocation-proposals/{submitted}/apply",
        json={
            "expected_event_version": 2,
            "operation_id": str(uuid4()),
        },
    )
    assert blocked_apply.status_code == 409
    assert snapshot(author, payment_id) == before


@pytest.mark.parametrize(
    "outcome", ["returned", "rejected_issue_remains", "rejected_original_preserved"]
)
def test_a10_a22_review_outcome_retry_has_one_decision_and_one_audit_effect(
    runtime, independent_reviewers, outcome, count_rows
):
    author, _, reviewer = independent_reviewers
    case, payment_id = protected_case(runtime, independent_reviewers)
    submitted = proposal(author, payment_id, {case["id"]: "2000.00"})
    operation_id = str(uuid4())
    body = {
        "expected_event_version": 1,
        "operation_id": operation_id,
        "outcome": outcome,
        "reason": "Independent fixed review rationale",
    }
    url = f"/api/allocation-proposals/{submitted}/review-outcomes"
    first = reviewer.post(url, json=body)
    assert first.status_code == 200, first.text
    audits = count_rows(AuditEvent)
    recovered = reviewer.get(f"/api/allocation-operations/{operation_id}")
    assert recovered.status_code == 200, recovered.text
    assert recovered.json() == first.json()
    assert reviewer.post(url, json=body).json() == first.json()
    assert count_rows(AuditEvent) == audits
    changed = reviewer.post(url, json={**body, "reason": "Changed request under same identity"})
    assert changed.status_code == 409
    assert count_rows(AuditEvent) == audits
    assert author.get(f"/api/allocation-operations/{operation_id}").status_code == 404
    assert reviewer.get(f"/api/allocation-proposals/{submitted}").json()["version"] == 2


def test_a13_concurrent_overlapping_submissions_keep_loser_draft_and_reserve_no_money(
    runtime, ops_a, ops_b
):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires independent PostgreSQL connections")
    cases, payment_id = setup_http(ops_a)
    drafts = [
        save(ops_a, payment_id, {cases[0]["id"]: "1000.00"}),
        save(ops_b, payment_id, {cases[0]["id"]: "900.00"}),
    ]
    results = race_requests(
        runtime, [lambda: submit(ops_a, drafts[0]), lambda: submit(ops_b, drafts[1])]
    )
    assert sorted(item["response"].status_code for item in results) == [201, 409]
    loser = next(item for item in results if item["response"].status_code == 409)
    assert loser["response"].json()["error"]["code"] == "ALLOCATION_PROPOSAL_OVERLAP"
    api = [ops_a, ops_b][loser["index"]]
    retained = api.get(f"/api/allocation-drafts/{drafts[loser['index']]}")
    assert retained.status_code == 200
    assert retained.json()["fields"]["lines"][0]["amount"] == ["1000.00", "900.00"][loser["index"]]
    current = snapshot(ops_a, payment_id)
    assert current["version"] == 0
    assert Decimal(current["allocated"]) == 0
    assert Decimal(current["remaining"]) == Decimal("3600.00")


def test_a12_concurrent_source_conflict_never_publishes_a_reduced_effective_balance(
    runtime, ops_a, ops_b
):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires independent PostgreSQL source/allocation transactions")
    cases, payment_id = setup_http(ops_a)
    submitted = proposal(ops_a, payment_id, {cases[0]["id"]: "1000.00"})
    changed = payment_payload()
    changed["rows"][0]["amount"] = "900.00"
    results = race_requests(
        runtime,
        [
            lambda: apply(ops_a, submitted),
            lambda: ops_b.post(
                "/api/actual-payment-imports",
                headers={"Idempotency-Key": str(uuid4())},
                json=changed,
            ),
        ],
    )
    assert results[0]["response"].status_code in {200, 409}
    assert results[1]["response"].status_code == 201
    assert results[1]["response"].json()["rows"][0]["outcome"] == "conflict"
    current = snapshot(ops_a, payment_id)
    assert Decimal(current["source_amount"]) == Decimal("3600.00")
    assert current["source_usable"] is False
    assert "source_conflict" in current["source_issues"]
    assert Decimal(current["allocated"]) in {Decimal("0"), Decimal("1000.00")}


def test_a16_http_audit_failure_rolls_back_every_line_receipt_and_audit_then_recovers(
    runtime, ops_a, monkeypatch, count_rows
):
    from app.modules.allocations import store
    from app.modules.allocations.models import AllocationLedgerEntry

    cases, payment_id = setup_http(ops_a)
    submitted = proposal(ops_a, payment_id, {cases[0]["id"]: "1000.00", cases[1]["id"]: "1200.00"})
    operation_id = str(uuid4())
    original = store.append_event
    audits = count_rows(AuditEvent)
    versions = [ops_a.get(f"/api/cases/{case['id']}").json()["version"] for case in cases]

    def fail_after_real_audit(*args, **kwargs):
        result = original(*args, **kwargs)
        if kwargs.get("event_type") == "allocation.applied":
            raise RuntimeError("Synthetic failure after real ledger/audit writes")
        return result

    with monkeypatch.context() as scoped:
        scoped.setattr(store, "append_event", fail_after_real_audit)
        with pytest.raises(RuntimeError, match="after real ledger/audit writes"):
            apply(ops_a, submitted, operation_id)
    assert snapshot(ops_a, payment_id)["version"] == 0
    assert count_rows(AllocationLedgerEntry) == 0
    assert count_rows(AuditEvent) == audits
    assert ops_a.get(f"/api/allocation-operations/{operation_id}").status_code == 404
    assert [ops_a.get(f"/api/cases/{case['id']}").json()["version"] for case in cases] == versions
    assert ops_a.get(f"/api/allocation-proposals/{submitted}").json()["version"] == 1
    recovered = apply(ops_a, submitted, operation_id)
    assert recovered.status_code == 200, recovered.text
    assert snapshot(ops_a, payment_id)["version"] == 1
    assert Decimal(snapshot(ops_a, payment_id)["allocated"]) == Decimal("2200.00")


def test_a16_new_group_differences_need_new_review_but_unchanged_c_keeps_approval(
    runtime, independent_reviewers
):
    from test_actual_payment_imports_api import calculated_case
    from test_client_feedback import accept, approve_difference

    author, _, reviewer = independent_reviewers
    # All three obligations use explicit manual attribution from a shared legacy
    # source. None has a known SOW that this monetary fixture claims to corroborate.
    first, calculation = calculated_case(
        author,
        runtime,
        "PHASE3-INDEPENDENT-GROUP",
        case_fields={"business_reference": None},
    )
    cases, calculations = [first], [calculation]
    for label in ("B", "C"):
        case = create(
            author,
            {
                "subject": "Synthetic group " + label,
                "description": "Separate obligation",
                "approved_hours": "20.00",
                "agreed_rate": "300.00",
                "work_start_date": "2026-02-01",
                "work_end_date": "2026-02-28",
            },
        ).json()
        result = author.post(
            f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
        )
        assert result.status_code == 201, result.text
        cases.append(case)
        calculations.append(result.json())
    data = payment_payload()
    data["rows"] = data["rows"][:1]
    imported = import_payments(author, data, str(uuid4()))
    payment_id = imported["rows"][0]["actual_payment"]["id"]
    amounts = dict(
        zip([case["id"] for case in cases], ["1000.00", "1200.00", "100.00"], strict=True)
    )
    assert apply(author, proposal(author, payment_id, amounts)).status_code == 200
    original_runs = []
    for case, calc in zip(cases, calculations, strict=True):
        compared = run_comparison(author, case, calc, imported)
        requested = accept(author, case, compared, submission_id=str(uuid4()))
        assert requested.status_code == 201, requested.text
        approve_difference(reviewer, case)
        original_runs.append(compared)
    correction = proposal(
        author, payment_id, {**amounts, cases[0]["id"]: "800.00", cases[1]["id"]: "1400.00"}
    )
    assert reviewer.get(f"/api/allocation-proposals/{correction}").json()["requires_review"] is True
    response = apply(reviewer, correction)
    assert response.status_code == 200, response.text
    assert set(response.json()["changed_case_ids"]) == {cases[0]["id"], cases[1]["id"]}
    for index in (0, 1):
        compared = run_comparison(author, cases[index], calculations[index], imported)
        assert Decimal(compared["variance"]) != 0
        current = author.get(f"/api/cases/{cases[index]['id']}/reconciliation").json()["snapshot"]
        assert current["difference_reviewed"] is False
    unchanged = author.get(f"/api/cases/{cases[2]['id']}/reconciliation").json()["snapshot"]
    assert unchanged["run_id"] == original_runs[2]["id"]
    assert unchanged["stale"] is False
    assert unchanged["difference_reviewed"] is True
