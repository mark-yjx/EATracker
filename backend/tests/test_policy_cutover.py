"""66 cutover blocks new immediate writes without losing committed-result recovery."""

from uuid import uuid4

import pytest
from test_policy_publication import LATE, PS, REVIEW, ROOT, counts, preview, publish
from test_review_policy import confirmation, threshold_update

LEGACY_WRITES = [
    ("/api/review-policy/confirmation", confirmation),
    ("/api/review-policy", threshold_update),
    (
        "/api/late-payment-policy",
        lambda: {
            "expected_version": 0,
            "follow_up_after_days": 4,
            "reason": "Synthetic legacy policy change",
        },
    ),
]


@pytest.mark.parametrize("path,body", LEGACY_WRITES)
def test_cutover_rejects_new_legacy_writes_without_policy_or_audit_changes(
    admin, ops_a, runtime, path, body
):
    runtime["settings"].policy_publication_required = True
    before = counts(runtime)
    response = admin.put(path, json=body())
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "POLICY_PREVIEW_REQUIRED"
    assert response.json()["error"]["settings_path"] == ROOT
    assert ops_a.put(path, json=body()).status_code == 403
    assert counts(runtime) == before


@pytest.mark.parametrize("path,body", LEGACY_WRITES)
def test_client_cannot_disable_cutover_or_supply_its_own_publication_context(
    admin, runtime, path, body
):
    runtime["settings"].policy_publication_required = True
    before = counts(runtime)
    response = admin.put(
        path,
        json={**body(), "publication_required": False, "preview_id": str(uuid4())},
    )
    assert response.status_code == 422
    assert counts(runtime) == before


@pytest.mark.parametrize("values", [PS, LATE, REVIEW])
def test_enforced_mode_publishes_only_through_the_frozen_preview(admin, ops_a, runtime, values):
    runtime["settings"].policy_publication_required = True
    assert ops_a.get(ROOT).json()["write_mode"] == "preview_required"
    frozen = preview(admin, values).json()
    before = counts(runtime)
    assert publish(admin, frozen, confirmed=False).status_code == 422
    assert publish(admin, frozen, preview_sha256="a" * 64).status_code == 409
    assert counts(runtime) == before
    result = publish(admin, frozen, submission_id="enforced-publication")
    assert result.status_code == 200, result.text
    assert publish(admin, frozen, submission_id="enforced-publication").json() == result.json()
    assert ops_a.get(ROOT).json()["effective_versions"][values["kind"]] == 1
    assert ops_a.get(f"{ROOT}/{values['kind']}/history").json()[0]["version"] == 1


def test_legacy_submission_recovery_survives_cutover_without_creating_another_revision(
    admin, ops_a, runtime
):
    first_body = confirmation()
    first = admin.put("/api/review-policy/confirmation", json=first_body)
    second_body = threshold_update()
    second = admin.put("/api/review-policy", json=second_body)
    assert first.status_code == second.status_code == 200
    old_history = admin.get("/api/review-policy/history").json()
    before = counts(runtime)
    runtime["settings"].policy_publication_required = True
    for path, payload, original in (
        ("/api/review-policy/confirmation", first_body, first),
        ("/api/review-policy", second_body, second),
    ):
        recovered = admin.put(path, json=payload)
        assert recovered.status_code == 200 and recovered.json() == original.json()
        changed = admin.put(path, json={**payload, "threshold": "199.99"})
        assert changed.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
        assert ops_a.put(path, json=payload).status_code == 403
        new_write = admin.put(path, json={**payload, "submission_id": str(uuid4())})
        assert new_write.json()["error"]["code"] == "POLICY_PREVIEW_REQUIRED"
    assert counts(runtime) == before
    assert admin.get("/api/review-policy/history").json() == old_history
    assert ops_a.get("/api/review-policy").json()["version"] == 2


def test_cutover_preserves_existing_late_policy_and_history(admin, ops_a, runtime):
    body = LEGACY_WRITES[2][1]()
    assert admin.put("/api/late-payment-policy", json=body).status_code == 200
    current = ops_a.get("/api/late-payment-policy").json()
    history = ops_a.get("/api/late-payment-policy/history").json()
    before = counts(runtime)
    runtime["settings"].policy_publication_required = True
    changed = admin.put(
        "/api/late-payment-policy", json={**body, "expected_version": 1, "follow_up_after_days": 5}
    )
    assert changed.json()["error"]["code"] == "POLICY_PREVIEW_REQUIRED"
    assert ops_a.get("/api/late-payment-policy").json() == current
    assert ops_a.get("/api/late-payment-policy/history").json() == history
    assert counts(runtime) == before


def test_compatibility_mode_is_explicit_and_keeps_existing_clients_working(admin, ops_a):
    assert ops_a.get(ROOT).json()["write_mode"] == "compatibility"
    assert admin.put("/api/review-policy/confirmation", json=confirmation()).status_code == 200
    assert admin.put("/api/review-policy", json=threshold_update()).status_code == 200
    assert admin.put("/api/late-payment-policy", json=LEGACY_WRITES[2][1]()).status_code == 200
