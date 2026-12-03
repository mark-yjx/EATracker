"""Independent effective-policy regressions after integrating the corrected !90 head."""

from datetime import timedelta

import pytest
from test_payment_assessment import prepared, review
from test_payment_workflow_api import confirm
from test_policy_publication import preview, publish


@pytest.mark.parametrize("scheduled", [False, True], ids=["immediate", "scheduled"])
def test_effective_ps_stage_changes_assessment_without_payment_write(
    ops_a, admin, runtime, scheduled
):
    case, payment, draft, frozen = prepared(ops_a, runtime)
    assert confirm(ops_a, payment, draft, frozen)[0].status_code == 200
    before = review(ops_a, case)
    assert before["assessment"]["state"] == "no_open_exception"
    values = {
        "kind": "ps_code",
        "required_from_stage": "Requested",
        "decision_reference": "Synthetic handoff boundary, not a business default",
    }
    effective_at = runtime["clock"]() + timedelta(minutes=1) if scheduled else None
    response = preview(
        admin, values, effective_at=effective_at.isoformat() if effective_at else None
    )
    assert response.status_code == 201, response.text
    result = publish(admin, response.json())
    assert result.status_code == 200, result.text
    if scheduled:
        assert review(ops_a, case)["assessment"]["state"] == "no_open_exception"
        runtime["clock"].advance(61)
    assert ops_a.get("/api/settings/policies").json()["effective_versions"]["ps_code"] == 1
    current = review(ops_a, case)
    assert current["snapshot"]["actual"] == before["snapshot"]["actual"]
    assert current["assessment"]["state"] == "needs_action", (
        "!90 handoff: the newly effective PS-stage policy must change assessment "
        "without an unrelated payment edit. Do not weaken this gate or invent a default stage."
    )
    assert any(
        "PS_CODE" in reason["code"] and reason["kind"] == "action"
        for reason in current["assessment"]["reasons"]
    )
