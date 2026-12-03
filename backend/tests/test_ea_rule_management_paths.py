"""Rule revision operations preserve historical rules and reject invalid lifecycle writes."""

from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from test_supervisor_ea_rules import _rule_payload

from app.core.errors import ApiError
from app.modules.calculations import supervisor as service
from app.modules.calculations.supervisor_schemas import EARuleAction
from app.security.principal import Principal

URL = "/api/supervisor/ea-rules"


def create(api, version="EA-BOUNDARY-2030", **changes):
    response = api.post(URL, json={**_rule_payload(version), **changes})
    assert response.status_code == 201, response.text
    return response.json()


def action(api, rule, name, **changes):
    return api.post(
        f"{URL}/{rule['id']}/{name}",
        json={
            "expected_lifecycle_version": rule["lifecycle_version"],
            "reason": "Synthetic lifecycle decision",
            **changes,
        },
    )


def test_rule_listing_checkpoint_status_and_missing_history_are_explicit(supervisor_api, ops_a):
    rule = create(supervisor_api)
    response = supervisor_api.get(URL)
    assert response.status_code == 200
    assert any(item["id"] == rule["id"] for item in response.json())
    status = supervisor_api.get(f"{URL}/checkpoint-status")
    assert status.status_code == 200
    assert status.json()["entry_count"] >= 1
    body = status.json()
    assert (
        body["pending_count"] + body["anchored_count"] + body["failed_count"] == body["entry_count"]
    )
    assert "remote verification requires the verifier command" in body["status_source"]
    assert ops_a.get(f"{URL}/checkpoint-status").status_code == 403
    assert supervisor_api.get(f"{URL}/999999").status_code == 404
    assert supervisor_api.get(f"{URL}/999999/history").status_code == 404


def test_duplicate_revision_and_reversed_creation_dates_are_rejected(supervisor_api):
    create(supervisor_api)
    duplicate = supervisor_api.post(URL, json=_rule_payload("EA-BOUNDARY-2030"))
    assert duplicate.status_code == 409
    invalid = supervisor_api.post(
        URL, json={**_rule_payload("EA-INVALID-DATES"), "effective_to": "2029-12-31"}
    )
    assert invalid.status_code == 422 and invalid.json()["error"]["code"] == "INVALID_EA_RULE"


@pytest.mark.parametrize("field", ["source_reference", "reason"])
def test_blank_rule_metadata_is_rejected_before_creation(supervisor_api, field):
    response = supervisor_api.post(URL, json={**_rule_payload(), field: "   "})
    assert response.status_code == 422


def test_blank_lifecycle_reason_is_rejected(supervisor_api):
    rule = create(supervisor_api)
    assert action(supervisor_api, rule, "validate", reason="   ").status_code == 422
    assert supervisor_api.get(f"{URL}/{rule['id']}").json()["lifecycle_version"] == 1


def test_unconfirmed_rule_cannot_be_published_even_after_structural_validation(supervisor_api):
    rule = create(supervisor_api, business_validation_status="pending")
    validated = action(supervisor_api, rule, "validate")
    assert validated.status_code == 200
    published = action(supervisor_api, validated.json(), "publish")
    assert published.status_code == 422
    assert published.json()["error"]["code"] == "EA_RULE_REVIEW_REQUIRED"
    assert supervisor_api.get(f"{URL}/{rule['id']}").json()["lifecycle_state"] == "validated"


def test_retired_rules_cannot_be_validated_retired_again_or_superseded(supervisor_api):
    rule = create(supervisor_api)
    response = action(supervisor_api, rule, "retire")
    assert response.status_code == 200
    retired = response.json()
    for name in ["validate", "retire"]:
        response = action(supervisor_api, retired, name)
        assert (
            response.status_code == 409
            and response.json()["error"]["code"] == "EA_RULE_STATE_CONFLICT"
        )
    response = action(supervisor_api, retired, "supersede", **_rule_payload("EA-REPLACEMENT"))
    assert response.status_code == 409


def test_superseding_creates_a_draft_revision_and_retains_both_lifecycle_histories(
    runtime, supervisor_api
):
    old = create(supervisor_api)
    response = action(supervisor_api, old, "supersede", **_rule_payload("EA-REPLACEMENT"))
    assert response.status_code == 201, response.text
    new = response.json()
    assert new["id"] != old["id"] and new["supersedes_rule_id"] == old["id"]
    assert new["lifecycle_state"] == "draft" and new["lifecycle_version"] == 1
    retained = supervisor_api.get(f"{URL}/{old['id']}").json()
    assert retained["lifecycle_state"] == "retired"
    assert retained["ea_rate"] == old["ea_rate"]
    assert [item["action"] for item in supervisor_api.get(f"{URL}/{old['id']}/history").json()] == [
        "created",
        "retired",
    ]
    principal = Principal(runtime["users"]["supervisor"], None, frozenset({"ea_rule_admin"}))
    with runtime["factory"]() as db:
        assert [item.action for item in service.list_lifecycle(db, principal, new["id"])] == [
            "created"
        ]


def test_supersede_collision_and_database_constraint_roll_back_original_retirement(supervisor_api):
    old = create(supervisor_api)
    create(supervisor_api, "EA-ALREADY-EXISTS")
    duplicate = action(supervisor_api, old, "supersede", **_rule_payload("EA-ALREADY-EXISTS"))
    assert duplicate.status_code == 409
    invalid = action(
        supervisor_api,
        old,
        "supersede",
        **{**_rule_payload("EA-BAD-PERIOD"), "effective_to": "2029-12-31"},
    )
    assert invalid.status_code == 409 and invalid.json()["error"]["code"] == "EA_RULE_CONFLICT"
    current = supervisor_api.get(f"{URL}/{old['id']}").json()
    assert current["lifecycle_state"] == "draft" and current["lifecycle_version"] == 1
    assert len(supervisor_api.get(f"{URL}/{old['id']}/history").json()) == 1


def test_untrusted_invalid_rule_values_are_reported_together_before_validation_event(monkeypatch):
    rule = SimpleNamespace(
        id=1,
        ea_rate=Decimal("-1"),
        effective_from=date(2030, 2, 1),
        effective_to=date(2030, 1, 1),
        source_reference=None,
        formula_version="unsupported",
        rounding_version="unsupported",
    )
    monkeypatch.setattr(service, "_check_version", lambda *args: (rule, 1))
    monkeypatch.setattr(service, "_state", lambda *args: ("draft", 1))
    db = MagicMock()
    principal = Principal(uuid4(), None, frozenset({"ea_rule_admin"}))
    with pytest.raises(ApiError) as error:
        service.validate_rule(
            db,
            principal,
            lambda: datetime.now(UTC),
            1,
            EARuleAction(expected_lifecycle_version=1, reason="Validate imported metadata"),
        )
    assert error.value.code == "EA_RULE_INVALID"
    assert set(error.value.details["issues"]) == {
        "invalid_values",
        "missing_source",
        "unsupported_calculation_contract",
    }
    db.add.assert_not_called()
    db.rollback.assert_called_once_with()


def test_naive_clock_is_rejected_before_writing_rule_audit_history():
    db = MagicMock()
    principal = Principal(uuid4(), None, frozenset({"ea_rule_admin"}))
    with pytest.raises(RuntimeError, match="aware timestamp"):
        service._append_transition(
            db,
            principal,
            lambda: datetime(2030, 1, 1),
            SimpleNamespace(id=1),
            action="created",
            version=1,
            reason="Synthetic change",
        )
    db.add.assert_not_called()


@pytest.mark.parametrize(
    "counts,mode,expected",
    [
        ([], "disabled", "disabled"),
        ([], "moto", "empty"),
        ([("failed", 1), ("anchored", 2)], "moto", "failed"),
        ([("pending", 1), ("anchored", 2)], "moto", "pending"),
        ([("anchored", 2)], "moto", "anchored"),
    ],
)
def test_checkpoint_summary_does_not_claim_remote_verification(counts, mode, expected):
    db = MagicMock()
    db.get.return_value = None
    db.execute.return_value.all.return_value = counts
    principal = Principal(uuid4(), None, frozenset({"ea_rule_admin"}))
    result = service.checkpoint_status(db, principal, mode)
    assert result["status"] == expected and result["entry_count"] == sum(n for _, n in counts)
    assert result["chain_id"] is None
    assert "remote verification requires the verifier command" in result["status_source"]
