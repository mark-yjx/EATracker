"""Independent cross-module scenarios using published HTTP workflows and synthetic actors."""

from datetime import UTC, datetime
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from case_helpers import MINIMAL, create
from test_phase3_acceptance_intake import import_payments, payment_payload
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only
from test_phase3_acceptance_workflow import apply, setup_http, snapshot

from app.modules.accounts.models import UserCapability


@pytest.fixture(autouse=True)
def integrated_services(runtime):
    paths = runtime["app"].openapi()["paths"]
    if "/api/actual-payments/{payment_id}/allocation" not in paths:
        pytest.skip("Requires the delivered package 02 HTTP allocation API")


@pytest.fixture
def independent_reviewers(runtime, sign_in):
    from test_case_handover import _add_user

    _add_user(runtime, "phase3-independent", ["operations", "case_supervisor"])
    for name in ("ops-a", "ops-b"):
        with runtime["factory"]() as db:
            db.add(UserCapability(user_id=runtime["users"][name], capability="case_supervisor"))
            db.commit()
    return sign_in("ops-a"), sign_in("ops-b"), sign_in("phase3-independent")


def save(api, payment_id, amounts, *, parent=None):
    state = snapshot(api, payment_id)
    draft_id = str(uuid4())
    response = api.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={
            "expected_version": 0,
            "operation_id": str(uuid4()),
            "based_on_proposal_id": parent,
            "fields": {
                "source_token": state["source_token"],
                "allocation_version": state["version"],
                "currency": "AUD",
                "reason": "Independent synthetic acceptance attribution",
                "lines": [
                    {"case_id": case_id, "amount": amount, "attribution": "Synthetic evidence"}
                    for case_id, amount in amounts.items()
                ],
            },
        },
    )
    assert response.status_code == 200, response.text
    return draft_id


def submit(api, draft_id):
    return api.post(
        f"/api/allocation-drafts/{draft_id}/proposals",
        json={"expected_draft_version": 1, "operation_id": str(uuid4())},
    )


def proposal(api, payment_id, amounts, *, parent=None):
    draft_id = save(api, payment_id, amounts, parent=parent)
    response = submit(api, draft_id)
    assert response.status_code == 201, response.text
    return response.json()["resource_id"]


def decision(api, proposal_id, outcome):
    return api.post(
        f"/api/allocation-proposals/{proposal_id}/review-outcomes",
        json={
            "expected_event_version": 1,
            "operation_id": str(uuid4()),
            "outcome": outcome,
            "reason": "Independent synthetic decision: " + outcome,
        },
    )


def run_comparison(api, case, calculation, imported):
    response = api.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": str(uuid4())},
        json={
            "expected_case_version": api.get(f"/api/cases/{case['id']}").json()["version"],
            "calculation_result_id": calculation["id"],
            "expected_currency": "AUD",
            "source_import_id": imported["id"],
            "reason": "Synthetic acceptance comparison against confirmed allocations",
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def advance_to_processing(api, case):
    for stage in ("Approved", "Submitted to HR", "Payroll Processing"):
        response = api.patch(
            f"/api/cases/{case['id']}",
            json={
                "expected_version": case["version"],
                "stage": stage,
                "outcome": {"source": "Synthetic confirmation", "reference": f"SYN-{stage}"},
            },
        )
        assert response.status_code == 200, response.text
        case = response.json()
    return case


def test_a08_instalments_sum_once_and_no_allocation_is_inferred(ops_a, runtime):
    from test_actual_payment_imports_api import calculated_case, payload

    case, calculation = calculated_case(ops_a, runtime, "PHASE3-INSTALMENTS")
    data = payload(amount="800.00")
    data["rows"][0].update(
        payment_reference=case["payment_id"], payment_reference_type="internal_payment_id"
    )
    data["rows"].append(
        {**data["rows"][0], "external_row_id": "instalment-final", "amount": "1200.00"}
    )
    imported = import_payments(ops_a, data, str(uuid4()))
    payment_ids = [row["actual_payment"]["id"] for row in imported["rows"]]
    assert all(Decimal(snapshot(ops_a, value)["allocated"]) == 0 for value in payment_ids)
    for payment_id, amount in zip(payment_ids, ("800.00", "1200.00"), strict=True):
        submitted = proposal(ops_a, payment_id, {case["id"]: amount})
        response = apply(ops_a, submitted)
        assert response.status_code == 200, response.text
    compared = run_comparison(ops_a, case, calculation, imported)
    assert Decimal(compared["actual_amount"]) == Decimal("2000.00")
    assert Decimal(compared["variance"]) == 0
    assert ops_a.get(f"/api/cases/{case['id']}").json()["stage"] == "Requested"
    repeat = import_payments(ops_a, data, str(uuid4()))
    assert all(row["outcome"] == "duplicate" for row in repeat["rows"])
    assert [row["actual_payment"]["id"] for row in repeat["rows"]] == payment_ids
    assert all(snapshot(ops_a, value)["version"] == 1 for value in payment_ids)


def test_a13_overlap_rejects_second_submission_without_erasing_draft(ops_a, ops_b):
    cases, payment_id = setup_http(ops_a)
    first = proposal(ops_a, payment_id, {cases[0]["id"]: "1000.00"})
    second_draft = save(ops_b, payment_id, {cases[0]["id"]: "900.00"})
    blocked = submit(ops_b, second_draft)
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["error"]["code"] == "ALLOCATION_PROPOSAL_OVERLAP"
    retained = ops_b.get(f"/api/allocation-drafts/{second_draft}")
    assert retained.status_code == 200
    assert retained.json()["fields"]["lines"][0]["amount"] == "900.00"
    assert snapshot(ops_a, payment_id)["version"] == 0
    assert ops_a.get(f"/api/allocation-proposals/{first}").json()["version"] == 1


def test_a12_a13_changed_source_blocks_frozen_proposal_and_preserves_original(ops_a):
    cases, payment_id = setup_http(ops_a)
    submitted = proposal(ops_a, payment_id, {cases[0]["id"]: "1000.00"})
    before = ops_a.get(f"/api/allocation-proposals/{submitted}").json()
    data = payment_payload()
    data["rows"][0]["amount"] = "3500.00"
    imported = import_payments(ops_a, data, str(uuid4()))
    assert imported["rows"][0]["outcome"] == "conflict"
    blocked = apply(ops_a, submitted)
    assert blocked.status_code == 409, blocked.text
    current = snapshot(ops_a, payment_id)
    assert current["version"] == 0
    assert Decimal(current["source_amount"]) == Decimal("3600.00")
    after = ops_a.get(f"/api/allocation-proposals/{submitted}").json()
    assert after["lines"] == before["lines"]
    assert after["source_token"] == before["source_token"]


def test_a15_approved_difference_protects_one_cent_and_proxy_submitter_lineage(
    runtime, independent_reviewers
):
    from test_client_feedback import accept, approve_difference
    from test_phase3_acceptance_comparison import compare

    editor, submitter, reviewer = independent_reviewers
    case, imported, compared = compare(editor, runtime)
    request = accept(editor, case, compared, submission_id=str(uuid4()))
    assert request.status_code == 201, request.text
    approve_difference(reviewer, case)
    payment_id = imported["rows"][0]["actual_payment"]["id"]
    first = proposal(editor, payment_id, {case["id"]: "2000.00"})
    frozen = editor.get(f"/api/allocation-proposals/{first}").json()
    assert frozen["requires_review"] is True
    assert apply(editor, first).status_code == 403
    returned = decision(reviewer, first, "returned")
    assert returned.status_code == 200, returned.text
    copied = proposal(submitter, payment_id, {case["id"]: "2000.00"}, parent=first)
    fixed = reviewer.get(f"/api/allocation-proposals/{copied}").json()
    assert editor.user_id in fixed["material_editor_ids"]
    assert fixed["submitted_by_user_id"] == submitter.user_id
    assert apply(editor, copied).status_code == 403
    assert apply(submitter, copied).status_code == 403
    assert Decimal(snapshot(editor, payment_id)["allocated"]) == Decimal("2000.01")
    approved = apply(reviewer, copied)
    assert approved.status_code == 200, approved.text
    assert Decimal(snapshot(editor, payment_id)["allocated"]) == Decimal("2000.00")


def test_a06_accepted_cent_difference_preserves_money_and_unrelated_blocker(
    runtime, independent_reviewers
):
    from test_client_feedback import accept, approve_difference
    from test_phase3_acceptance_comparison import compare

    author, _, reviewer = independent_reviewers
    case, _, compared = compare(author, runtime)
    blocker = author.post(
        f"/api/cases/{case['id']}/blockers",
        json={
            "description": "Separate synthetic identity investigation remains open",
        },
    )
    assert blocker.status_code == 201, blocker.text
    submitted = accept(author, case, compared, submission_id=str(uuid4()))
    assert submitted.status_code == 201, submitted.text
    approve_difference(reviewer, case)
    result = author.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert result["difference_reviewed"] is True
    assert Decimal(result["comparison"]["variance"]["amount"]) == Decimal("0.01")
    current = author.get(f"/api/cases/{case['id']}").json()
    assert current["is_blocked"] is True
    assert current["stage"] == "Requested"


@pytest.mark.parametrize("outcome", ["returned", "rejected_issue_remains", "withdrawn"])
def test_a22_nonapproval_outcomes_keep_money_and_case_stage_unchanged(
    independent_reviewers, outcome
):
    ops_a, _, reviewer = independent_reviewers
    cases, payment_id = setup_http(ops_a)
    submitted = proposal(ops_a, payment_id, {cases[0]["id"]: "1000.00"})
    actor = ops_a if outcome == "withdrawn" else reviewer
    result = decision(actor, submitted, outcome)
    assert result.status_code == 200, result.text
    frozen = ops_a.get(f"/api/allocation-proposals/{submitted}").json()
    assert frozen["status"] == outcome
    assert snapshot(ops_a, payment_id)["version"] == 0
    assert ops_a.get(f"/api/cases/{cases[0]['id']}").json()["stage"] == "Requested"


def test_a25_restore_retains_task_deadline_and_ineligible_owner_history(
    ops_a, runtime, independent_reviewers
):
    _, _, supervisor = independent_reviewers
    case = create(ops_a, MINIMAL).json()
    deadline = "2026-10-07T00:05:00Z"
    action = ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "description": "Synthetic overdue evidence follow-up",
            "deadline": deadline,
            "deadline_source": "Synthetic original HR deadline",
        },
    )
    assert action.status_code == 201, action.text
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    archived = ops_a.post(
        f"/api/cases/{case['id']}/archive",
        json={
            "expected_version": current["version"],
            "reason": "Synthetic retained task",
        },
    )
    assert archived.status_code == 200, archived.text
    runtime["clock"].current = datetime(2026, 10, 7, 0, 9, tzinfo=UTC)
    from app.modules.accounts.models import User

    with runtime["factory"]() as db:
        db.get(User, UUID(ops_a.user_id)).active = False
        db.commit()
    retained = supervisor.get(f"/api/cases/{case['id']}").json()
    restored = supervisor.post(
        f"/api/cases/{case['id']}/restore",
        json={
            "expected_version": retained["version"],
            "reason": "Explicit independent Restore",
        },
    )
    assert restored.status_code == 200, restored.text
    result = restored.json()
    assert result["owner_user_id"] == ops_a.user_id
    assert result["owner_needs_assignment"] is True
    assert result["current_action"]["id"] == action.json()["id"]
    assert result["current_action"]["deadline"] == deadline
    assert result["current_action"]["due_state"] == "overdue"
    assert result["current_action"]["completed_at"] is None


def test_a27_late_processing_and_missing_date_reach_followup_queue(ops_a, admin, runtime):
    configured = admin.put(
        "/api/late-payment-policy",
        json={
            "expected_version": 0,
            "follow_up_after_days": 1,
            "reason": "Synthetic test-only threshold",
            "decision_reference": "Synthetic decision",
        },
    )
    assert configured.status_code == 200, configured.text
    dated = create(
        ops_a,
        {
            **MINIMAL,
            "expected_payment_date": "2026-10-01",
            "expected_payment_date_source": "Synthetic HR schedule",
        },
    ).json()
    missing = create(ops_a, MINIMAL).json()
    dated = advance_to_processing(ops_a, dated)
    missing = advance_to_processing(ops_a, missing)
    assert dated["late_payment"]["state"] == "late"
    assert dated["late_payment"]["elapsed_days"] == 6
    assert missing["late_payment"]["state"] == "missing_due_date"
    queue = ops_a.get("/api/cases/attention?include=all&kind=late_payment")
    assert queue.status_code == 200, queue.text
    assert {dated["id"], missing["id"]} <= {item["case_id"] for item in queue.json()["items"]}


@pytest.mark.parametrize("hour,minute,elapsed", [(12, 59, 6), (13, 0, 7)])
def test_a29_sydney_midnight_changes_elapsed_day_not_calendar_due_date(
    ops_a, runtime, hour, minute, elapsed, sign_in
):
    case = create(
        ops_a,
        {
            **MINIMAL,
            "expected_payment_date": "2026-10-01",
            "expected_payment_date_source": "Synthetic Sydney calendar",
        },
    ).json()
    case = advance_to_processing(ops_a, case)
    runtime["clock"].current = datetime(2026, 10, 7, hour, minute, tzinfo=UTC)
    fresh = sign_in("ops-a")
    response = fresh.get(f"/api/cases/{case['id']}")
    assert response.status_code == 200, response.text
    current = response.json()
    assert current["expected_payment_date"] == "2026-10-01"
    assert current["late_payment"]["elapsed_days"] == elapsed
    assert current["late_payment"]["day_basis"] == "sydney_calendar_days"


def test_a30_note_and_task_changes_do_not_invalidate_current_comparison(ops_a, runtime):
    from test_phase3_acceptance_comparison import compare

    case, _, compared = compare(ops_a, runtime)
    url = f"/api/cases/{case['id']}/reconciliation"
    before = ops_a.get(url).json()["snapshot"]
    note = ops_a.post(f"/api/cases/{case['id']}/comments", json={"body": "Synthetic ordinary note"})
    assert note.status_code == 201, note.text
    action = ops_a.post(
        f"/api/cases/{case['id']}/actions", json={"description": "Unrelated next action"}
    )
    assert action.status_code == 201, action.text
    after = ops_a.get(url).json()["snapshot"]
    assert after["run_id"] == compared["id"]
    assert after["stale"] is False
    assert after["comparison"] == before["comparison"]


def test_a30_unchanged_repeat_import_does_not_make_saved_comparison_stale(ops_a, runtime):
    from test_actual_payment_imports_api import payload
    from test_phase3_acceptance_comparison import compare

    case, imported, compared = compare(ops_a, runtime)
    data = payload(amount="2000.01")
    data["rows"][0].update(
        payment_reference=case["payment_id"], payment_reference_type="internal_payment_id"
    )
    repeated = import_payments(ops_a, data, str(uuid4()))
    assert repeated["rows"][0]["outcome"] == "duplicate"
    assert (
        repeated["rows"][0]["actual_payment"]["id"] == imported["rows"][0]["actual_payment"]["id"]
    )
    current = ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"]
    assert current["run_id"] == compared["id"]
    assert current["stale"] is False, (
        "An unchanged repeat import must not invalidate the conclusion"
    )


def test_a16_reassignment_invalidates_a_b_comparisons_but_not_unchanged_c(ops_a, runtime):
    from test_actual_payment_imports_api import calculated_case

    first, calculation = calculated_case(ops_a, runtime, "PHASE3-GROUP-CORRECTION")
    cases = [first]
    calculations = [calculation]
    for label in ("B", "C"):
        case = create(
            ops_a,
            {
                "subject": "Synthetic obligation " + label,
                "description": "Independent obligation",
                "approved_hours": "20.00",
                "agreed_rate": "300.00",
                "work_start_date": "2026-02-01",
                "work_end_date": "2026-02-28",
            },
        ).json()
        saved = ops_a.post(
            f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
        )
        assert saved.status_code == 201, saved.text
        cases.append(case)
        calculations.append(saved.json())
    data = payment_payload()
    data["rows"] = data["rows"][:1]
    imported = import_payments(ops_a, data, str(uuid4()))
    payment_id = imported["rows"][0]["actual_payment"]["id"]
    initial = dict(
        zip([case["id"] for case in cases], ["1000.00", "1200.00", "100.00"], strict=True)
    )
    first_group = apply(ops_a, proposal(ops_a, payment_id, initial))
    assert first_group.status_code == 200, first_group.text
    original = [
        run_comparison(ops_a, case, calc, imported)
        for case, calc in zip(cases, calculations, strict=True)
    ]
    changed = {**initial, cases[0]["id"]: "800.00", cases[1]["id"]: "1400.00"}
    applied = apply(ops_a, proposal(ops_a, payment_id, changed))
    assert applied.status_code == 200, applied.text
    assert set(applied.json()["changed_case_ids"]) == {cases[0]["id"], cases[1]["id"]}
    after = [
        ops_a.get(f"/api/cases/{case['id']}/reconciliation").json()["snapshot"] for case in cases
    ]
    assert [value["stale"] for value in after] == [False, False, False]
    assert [value["actual"]["amount"]["amount"] for value in after] == [
        "800.00",
        "1400.00",
        "100.00",
    ]
    assert after[0]["run_id"] != original[0]["id"]
    assert after[1]["run_id"] != original[1]["id"]
    assert after[2]["run_id"] == original[2]["id"]
    state = snapshot(ops_a, payment_id)
    assert {line["case_id"]: Decimal(line["amount"]) for line in state["lines"]} == {
        key: Decimal(value) for key, value in changed.items()
    }


@pytest.mark.parametrize("historical_stage", ["Paid", "Reconciled"])
def test_a23_historical_paid_cases_archive_without_releasing_money(
    ops_a, runtime, independent_reviewers, historical_stage, sign_in
):
    from test_case_handover import _add_user

    from app.modules.cases.models import Case

    _, _, reviewer = independent_reviewers
    _add_user(runtime, "phase3-ordinary-archive", ["operations"])
    ops_a = sign_in("phase3-ordinary-archive")
    cases, payment_id = setup_http(ops_a)
    target = cases[0]
    allocated = apply(ops_a, proposal(ops_a, payment_id, {target["id"]: "1000.00"}))
    assert allocated.status_code == 200, allocated.text
    # This is an explicitly seeded retained historical stage, not proof of completion eligibility.
    with runtime["factory"]() as db:
        db.get(Case, target["id"]).stage = historical_stage
        db.commit()
    current = ops_a.get(f"/api/cases/{target['id']}").json()
    archived = ops_a.post(
        f"/api/cases/{target['id']}/archive",
        json={
            "expected_version": current["version"],
            "reason": "Synthetic historical Archive",
        },
    )
    assert archived.status_code == 200, archived.text
    state = snapshot(ops_a, payment_id)
    assert Decimal(state["allocated"]) == Decimal("1000.00")
    assert Decimal(state["remaining"]) == Decimal("2600.00")
    retained = reviewer.get(f"/api/cases/{target['id']}").json()
    assert retained["stage"] == historical_stage and retained["archived"] is True
    denied = ops_a.post(
        f"/api/cases/{target['id']}/restore",
        json={
            "expected_version": retained["version"],
            "reason": "Unauthorized Restore attempt",
        },
    )
    assert denied.status_code in {403, 404}
    assert snapshot(ops_a, payment_id) == state
