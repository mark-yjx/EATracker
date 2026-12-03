"""Evidence-backed resolution with an independent reviewer, never an amount override."""

from uuid import uuid4

import pytest
from case_helpers import create, fetch, history
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from test_case_handover import _add_user
from test_client_feedback import accept, comparison, review


@pytest.fixture
def reviewers(runtime, sign_in):
    for name in ("reviewer-a", "reviewer-b"):
        _add_user(runtime, name, ["operations", "case_supervisor"])
    _add_user(
        runtime, "foreign-reviewer", ["operations", "case_supervisor"], team="Other synthetic team"
    )
    return sign_in("reviewer-a"), sign_in("reviewer-b"), sign_in("foreign-reviewer")


def blocker(ops, *, kind="ordinary"):
    case = create(ops).json()
    response = ops.post(
        f"/api/cases/{case['id']}/blockers",
        json={
            "description": "Synthetic evidence needed",
            "kind": kind,
            "expected_version": case["version"],
        },
    )
    assert response.status_code == 201, response.text
    item = response.json()
    return case, item, f"/api/cases/{case['id']}/blockers/{item['id']}"


def resolution(item, **overrides):
    return {
        "expected_version": item["case_version"],
        "resolved": True,
        "submission_id": str(uuid4()),
        "resolution_note": "**Checked** the signed evidence.\n\n- Confirmed the correction.",
        "note_format": "markdown",
        "evidence_reference": "Synthetic HR record HR-1",
        **overrides,
    }


def decision(version, **overrides):
    return {
        "expected_version": version,
        "submission_id": str(uuid4()),
        "decision": "approve",
        "note": "Independently checked the evidence.",
        **overrides,
    }


@pytest.mark.parametrize(
    "bad",
    [
        {"resolution_note": " "},
        {"evidence_reference": " "},
        {"submission_id": None},
        {"expected_version": None},
        {"resolution_note": "<img src=x onerror=alert(1)>"},
        {"evidence_reference": "bad\x00reference"},
    ],
)
def test_ordinary_resolution_requires_note_evidence_and_safe_editor_content(ops_a, bad):
    case, item, url = blocker(ops_a)
    response = ops_a.patch(url, json=resolution(item, **bad))
    assert response.status_code == 422, response.text
    assert fetch(ops_a, case["id"])["is_blocked"]
    assert len(history(ops_a, case["id"])) == 2


def test_ordinary_resolution_is_idempotent_and_auditable_without_advancing_case(
    ops_a, ops_b, runtime
):
    case, item, url = blocker(ops_a)
    body = resolution(item)
    response = ops_b.patch(url, json=body)
    assert response.status_code == 200, response.text
    resolved = response.json()
    assert resolved["resolution_status"] == "resolved"
    assert resolved["submitted_by_user_id"] == ops_b.user_id
    assert resolved["reviewed_by_user_id"] is None
    assert resolved["resolution_entries"][0]["blocker_description"] == item["description"]
    assert ops_b.patch(url, json=body).json() == resolved
    assert ops_b.patch(url, json={**body, "evidence_reference": "Changed"}).status_code == 409
    current = fetch(ops_a, case["id"])
    assert not current["is_blocked"] and current["stage"] == case["stage"]
    event = history(ops_a, case["id"])[0]
    assert event["details"]["evidence_reference"] == body["evidence_reference"]
    assert event["details"]["note_format"] == "markdown"
    for operation in (
        "DELETE FROM case_blocker_resolutions",
        "UPDATE case_blocker_resolutions SET note = 'changed'",
    ):
        with pytest.raises(DBAPIError), runtime["factory"]() as db:
            db.execute(text(operation))


def test_exception_requires_another_supervisor_and_preserves_request_snapshot(ops_a, reviewers):
    supervisor, other, foreign = reviewers
    case, item, url = blocker(supervisor, kind="business_exception")
    body = resolution(item)
    response = supervisor.patch(url, json=body)
    assert response.status_code == 200, response.text
    pending = response.json()
    assert pending["resolution_status"] == "pending_review" and not pending["is_resolved"]
    assert fetch(ops_a, case["id"])["is_blocked"]
    review_body = decision(pending["case_version"])
    assert supervisor.post(url + "/review", json=review_body).status_code == 403
    assert ops_a.post(url + "/review", json=review_body).status_code == 403
    assert foreign.post(url + "/review", json=review_body).status_code == 404
    assert ops_a.patch(url, json={"description": "Changed under review"}).status_code == 409
    approved = other.post(url + "/review", json=review_body)
    assert approved.status_code == 200, approved.text
    assert approved.json()["resolution_status"] == "approved"
    assert approved.json()["reviewed_by_user_id"] == other.user_id
    assert approved.json()["resolution_note"] == body["resolution_note"]
    assert len(approved.json()["resolution_entries"]) == 2
    assert other.post(url + "/review", json=review_body).json() == approved.json()
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]


def test_exception_changes_requested_stays_open_and_requires_a_new_submission(ops_a, reviewers):
    supervisor, _, _ = reviewers
    case, item, url = blocker(ops_a, kind="business_exception")
    pending = ops_a.patch(url, json=resolution(item)).json()
    changed = supervisor.post(
        url + "/review",
        json=decision(
            pending["case_version"],
            decision="request_changes",
            note="Attach the corrected reference.",
        ),
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["resolution_status"] == "changes_requested"
    assert fetch(ops_a, case["id"])["is_blocked"]
    submitted = ops_a.patch(
        url, json=resolution(changed.json(), evidence_reference="Corrected HR-2")
    )
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["resolution_status"] == "pending_review"
    assert len(submitted.json()["resolution_entries"]) == 3


def test_payment_difference_submission_cannot_self_approve_or_clear_attention(
    ops_a, runtime, reviewers
):
    supervisor, other, foreign = reviewers
    case, run, _, _ = comparison(ops_a, runtime)
    assert accept(ops_a, case, run, status="accepted_difference").status_code == 422
    result = accept(supervisor, case, run, status="pending_review", note_format="markdown")
    assert result.status_code == 201, result.text
    entry = result.json()["entries"][-1]
    url = f"/api/cases/{case['id']}/reconciliation/investigations/{entry['id']}/review"
    body = decision(1)
    assert not review(ops_a, case)["snapshot"]["difference_reviewed"]
    assert not review(ops_a, case)["snapshot"]["financial_completion_eligible"]
    assert ops_a.get("/api/cases/attention?kind=payment_review").json()["total"] == 1
    assert supervisor.post(url, json=body).status_code == 403
    assert ops_a.post(url, json=body).status_code == 403
    assert foreign.post(url, json=body).status_code == 404
    before = review(ops_a, case)["snapshot"]
    approved = other.post(url, json=body)
    assert approved.status_code == 200, approved.text
    assert other.post(url, json=body).json() == approved.json()
    assert other.post(url, json={**body, "note": "Changed"}).status_code == 409
    after = review(ops_a, case)["snapshot"]
    assert after["difference_reviewed"]
    assert after["financial_completion_eligible"]
    assert after["financial_completion_blockers"] == []
    assert before["comparison"] == after["comparison"]
    assert before["sources"] == after["sources"]
    assert approved.json()["entries"][-1]["review_of_id"] == entry["id"]
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]

    payment_id = after["sources"][0]["id"]
    allocation = other.get(f"/api/actual-payments/{payment_id}/allocation").json()
    draft_id = str(uuid4())
    saved = other.put(
        f"/api/actual-payments/{payment_id}/allocation-drafts/{draft_id}",
        json={
            "expected_version": 0,
            "operation_id": str(uuid4()),
            "fields": {
                "source_token": allocation["source_token"],
                "allocation_version": allocation["version"],
                "currency": "AUD",
                "lines": [
                    {
                        "case_id": case["id"],
                        "amount": "1999.98",
                        "attribution": "Synthetic protected correction after accepted difference.",
                    }
                ],
                "reason": "Test that the accepted conclusion protects its ledger basis.",
            },
        },
    )
    assert saved.status_code == 200, saved.text
    submitted = other.post(
        f"/api/allocation-drafts/{draft_id}/proposals",
        json={"expected_draft_version": 1, "operation_id": str(uuid4())},
    )
    assert submitted.status_code == 201, submitted.text
    proposal_id = submitted.json()["resource_id"]
    proposal = other.get(f"/api/allocation-proposals/{proposal_id}").json()
    assert proposal["requires_review"]
    assert proposal["status"] == "pending_review"
    self_apply = other.post(
        f"/api/allocation-proposals/{proposal_id}/apply",
        json={"expected_event_version": proposal["version"], "operation_id": str(uuid4())},
    )
    assert self_apply.status_code == 403, self_apply.text
    independent_apply = supervisor.post(
        f"/api/allocation-proposals/{proposal_id}/apply",
        json={"expected_event_version": proposal["version"], "operation_id": str(uuid4())},
    )
    assert independent_apply.status_code == 200, independent_apply.text
    # The protected financial correction does not approve the new one-cent difference.
    changed = review(ops_a, case)["snapshot"]
    assert not changed["difference_reviewed"]
    assert not changed["financial_completion_eligible"]
    assert not changed["stale"]
    assert "AMOUNT_DIFFERENCE" in changed["financial_completion_blockers"]


def test_payment_changes_requested_and_stale_request_cannot_be_approved(ops_a, runtime, reviewers):
    supervisor, _, _ = reviewers
    case, run, _, run_body = comparison(ops_a, runtime)
    result = accept(ops_a, case, run, status="pending_review").json()
    entry_id = result["entries"][-1]["id"]
    url = f"/api/cases/{case['id']}/reconciliation/investigations/{entry_id}/review"
    response = supervisor.post(url, json=decision(1, decision="request_changes"))
    assert response.status_code == 200, response.text
    assert response.json()["entries"][-1]["status"] == "changes_requested"
    assert not review(ops_a, case)["snapshot"]["difference_reviewed"]
    result = accept(
        ops_a, case, run, status="pending_review", submission_id="corrected", expected_version=2
    ).json()
    entry_id = result["entries"][-1]["id"]
    url = f"/api/cases/{case['id']}/reconciliation/investigations/{entry_id}/review"
    created = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "fresh-comparison"},
        json=run_body,
    )
    assert created.status_code == 201, created.text
    assert supervisor.post(url, json=decision(3)).status_code == 409
    assert not review(ops_a, case)["snapshot"]["difference_reviewed"]


def test_closed_blocker_timeline_remains_visible_with_actor_names(ops_a, ops_b, foreign_ops):
    case, item, url = blocker(ops_a)
    resolved = ops_b.patch(url, json=resolution(item))
    assert resolved.status_code == 200, resolved.text
    assert fetch(ops_a, case["id"])["open_blockers"] == []
    response = ops_a.get(f"/api/cases/{case['id']}/blockers")
    assert response.status_code == 200, response.text
    rows = response.json()
    assert len(rows) == 1 and rows[0]["is_resolved"]
    assert rows[0]["submitted_by_name"] == "ops-b"
    assert rows[0]["resolution_entries"][0]["actor_name"] == "ops-b"
    assert rows[0]["resolution_entries"][0]["created_at"]
    assert foreign_ops.get(f"/api/cases/{case['id']}/blockers").status_code == 404


def test_submitter_can_withdraw_a_pending_exception_resolution(ops_a, reviewers):
    """A lone Supervisor (or a mistaken submission) no longer strands the blocker."""
    supervisor, other, _ = reviewers
    case, item, url = blocker(supervisor, kind="business_exception")
    pending = supervisor.patch(url, json=resolution(item)).json()
    body = {
        "expected_version": pending["case_version"],
        "submission_id": str(uuid4()),
        "note": "Submitted the wrong evidence.",
    }
    # Only the submitter may take it back; a reviewer uses the review decision instead.
    assert other.post(url + "/withdraw", json=body).status_code == 403
    stale = {**body, "expected_version": pending["case_version"] - 1, "submission_id": "stale-1"}
    assert supervisor.post(url + "/withdraw", json=stale).status_code == 409
    withdrawn = supervisor.post(url + "/withdraw", json=body)
    assert withdrawn.status_code == 200, withdrawn.text
    result = withdrawn.json()
    assert result["resolution_status"] == "withdrawn" and not result["is_resolved"]
    assert result["reviewed_by_user_id"] is None and result["review_note"] is None
    assert [entry["status"] for entry in result["resolution_entries"]] == [
        "pending_review",
        "withdrawn",
    ]
    # Retrying the same submission is safe and adds nothing.
    assert supervisor.post(url + "/withdraw", json=body).json() == result
    assert fetch(ops_a, case["id"])["is_blocked"]
    review = decision(result["case_version"])
    assert other.post(url + "/review", json=review).status_code == 409
    again = {**body, "expected_version": result["case_version"], "submission_id": str(uuid4())}
    assert supervisor.post(url + "/withdraw", json=again).status_code == 409
    event = ops_a.get(f"/api/cases/{case['id']}/history").json()[0]
    assert event["event_type"] == "case.blocker_resolution_withdrawn"
    assert event["reason"] == "Submitted the wrong evidence."
    assert event["details"]["resolution_status"] == "withdrawn"
    # The blocker can be corrected and submitted again.
    resubmitted = supervisor.patch(
        url, json=resolution(result, evidence_reference="Corrected HR-2")
    )
    assert resubmitted.status_code == 200, resubmitted.text
    assert resubmitted.json()["resolution_status"] == "pending_review"
    approved = other.post(url + "/review", json=decision(resubmitted.json()["case_version"]))
    assert approved.json()["resolution_status"] == "approved"
    assert [entry["status"] for entry in approved.json()["resolution_entries"]] == [
        "pending_review",
        "withdrawn",
        "pending_review",
        "approved",
    ]
