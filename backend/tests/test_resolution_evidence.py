"""Evidence binding through the Phase 1 payment and supervisor review APIs."""

from uuid import uuid4

import pytest
from case_helpers import create
from test_case_evidence import upload
from test_case_handover import _add_user
from test_client_feedback import accept, comparison
from test_resolution_review import blocker, decision, resolution


@pytest.fixture
def evidence_supervisor(runtime, sign_in):
    _add_user(runtime, "evidence-supervisor", ["operations", "case_supervisor"])
    return sign_in("evidence-supervisor")


def test_blocker_resolution_binds_only_case_evidence_and_approval_preserves_it(
    ops_a,
    ops_b,
    evidence_supervisor,
):
    case, item, url = blocker(ops_a, kind="business_exception")
    other = create(ops_a).json()
    wrong = upload(ops_a, other).json()["id"]
    body = resolution(item, evidence_reference="", evidence_ids=[wrong])
    assert ops_a.patch(url, json=body).status_code == 422
    metadata = upload(ops_b, case).json()
    selected = [metadata["id"]]
    response = ops_a.patch(url, json={**body, "evidence_ids": selected})
    assert response.status_code == 200, response.text
    pending = response.json()
    assert pending["evidence_ids"] == selected
    assert pending["submitted_by_name"] == "ops-a"
    review_body = decision(pending["case_version"])
    assert (
        evidence_supervisor.post(
            url + "/review", json={**review_body, "evidence_ids": [wrong]}
        ).status_code
        == 422
    )
    approved = evidence_supervisor.post(url + "/review", json=review_body)
    assert approved.status_code == 200, approved.text
    assert approved.json()["reviewed_by_name"] == "evidence-supervisor"
    assert [entry["evidence_ids"] for entry in approved.json()["resolution_entries"]] == [
        selected,
        selected,
    ]
    assert ops_a.patch(url, json={**body, "evidence_ids": [str(uuid4())]}).status_code == 409


def test_payment_review_accepts_files_without_reference_and_preserves_snapshot(
    ops_a,
    evidence_supervisor,
    runtime,
):
    case, run, _, _ = comparison(ops_a, runtime)
    metadata = upload(ops_a, case).json()
    selected = [metadata["id"]]
    other = create(ops_a).json()
    wrong = upload(ops_a, other).json()["id"]
    assert accept(ops_a, case, run, evidence_reference="", evidence_ids=[wrong]).status_code == 422
    response = accept(
        ops_a, case, run, evidence_reference="", evidence_ids=selected, status="pending_review"
    )
    assert response.status_code == 201, response.text
    request = response.json()["entries"][-1]
    assert request["evidence_ids"] == selected
    url = f"/api/cases/{case['id']}/reconciliation/investigations/{request['id']}/review"
    approved = evidence_supervisor.post(url, json=decision(1))
    assert approved.status_code == 200, approved.text
    result = approved.json()["entries"][-1]
    assert result["evidence_ids"] == selected and result["review_of_id"] == request["id"]
    assert result["status"] == "accepted_difference"
