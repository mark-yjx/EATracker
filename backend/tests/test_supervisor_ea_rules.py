from datetime import date

from sqlalchemy import select, update

from app.modules.audit.chain import verify_chain
from app.modules.audit.checkpoints import deliver_pending
from app.modules.audit.models import AuditChainEntry, CheckpointOutbox
from app.modules.calculations.models import EARuleLifecycleEvent


def _rule_payload(version="EA-SYN-2030"):
    return {
        "version": version,
        "ea_rate": "61.2500",
        "effective_from": "2030-01-01",
        "effective_to": "2030-12-31",
        "business_validation_status": "confirmed",
        "source_reference": "Synthetic test authority reference",
        "reason": "Synthetic lifecycle test",
    }


def test_supervisor_rule_lifecycle_is_append_only_and_publication_waits_for_anchor(
    runtime, supervisor_api, ops_a, admin
):
    created = supervisor_api.post("/api/supervisor/ea-rules", json=_rule_payload())
    assert created.status_code == 201, created.text
    rule = created.json()
    assert rule["lifecycle_state"] == "draft"
    assert rule["lifecycle_version"] == 1

    denied_ops = ops_a.post("/api/supervisor/ea-rules", json=_rule_payload("EA-OPS-DENIED"))
    assert denied_ops.status_code == 403
    denied_admin = admin.post("/api/supervisor/ea-rules", json=_rule_payload("EA-ADMIN-DENIED"))
    assert denied_admin.status_code == 403

    validated = supervisor_api.post(
        f"/api/supervisor/ea-rules/{rule['id']}/validate",
        json={"expected_lifecycle_version": 1, "reason": "Structural checks passed"},
    )
    assert validated.status_code == 200, validated.text
    assert validated.json()["lifecycle_state"] == "validated"

    published = supervisor_api.post(
        f"/api/supervisor/ea-rules/{rule['id']}/publish",
        json={"expected_lifecycle_version": 2, "reason": "Reviewed for synthetic test"},
    )
    assert published.status_code == 200, published.text
    assert published.json()["lifecycle_state"] == "publish_pending"
    # Calculation-facing reads cannot use a rule until the publication event's
    # exact checkpoint has been successfully delivered and read back.
    assert all(
        item["version"] != "EA-SYN-2030" for item in ops_a.get("/api/calculation-rules").json()
    )

    if runtime["settings"].checkpoint_storage_mode == "moto":
        assert deliver_pending(runtime["factory"], runtime["settings"]) >= 1
    else:
        with runtime["factory"]() as db:
            publication = db.scalar(
                select(EARuleLifecycleEvent).where(
                    EARuleLifecycleEvent.rule_id == rule["id"],
                    EARuleLifecycleEvent.action == "published",
                )
            )
            entry = db.scalar(
                select(AuditChainEntry).where(
                    AuditChainEntry.audit_event_id == publication.audit_event_id
                )
            )
            db.execute(
                update(CheckpointOutbox)
                .where(CheckpointOutbox.chain_sequence == entry.sequence)
                .values(status="anchored", object_key="synthetic", object_version_id="synthetic")
            )
            assert verify_chain(db) == (True, None)
            db.commit()

    assert (
        supervisor_api.get(f"/api/supervisor/ea-rules/{rule['id']}").json()["lifecycle_state"]
        == "published"
    )
    assert any(
        item["version"] == "EA-SYN-2030" for item in ops_a.get("/api/calculation-rules").json()
    )

    retired = supervisor_api.post(
        f"/api/supervisor/ea-rules/{rule['id']}/retire",
        json={"expected_lifecycle_version": 3, "reason": "Synthetic test complete"},
    )
    assert retired.status_code == 200, retired.text
    assert retired.json()["lifecycle_state"] == "retired"
    assert all(
        item["version"] != "EA-SYN-2030" for item in ops_a.get("/api/calculation-rules").json()
    )
    history = supervisor_api.get(f"/api/supervisor/ea-rules/{rule['id']}/history")
    assert [item["action"] for item in history.json()] == [
        "created",
        "validated",
        "published",
        "retired",
    ]
    with runtime["factory"]() as db:
        assert verify_chain(db) == (True, None)


def test_supervisor_rule_version_conflicts_and_validation_errors(supervisor_api):
    created = supervisor_api.post("/api/supervisor/ea-rules", json=_rule_payload("EA-SYN-2031"))
    rule = created.json()
    stale = supervisor_api.post(
        f"/api/supervisor/ea-rules/{rule['id']}/validate",
        json={"expected_lifecycle_version": 9, "reason": "stale"},
    )
    assert stale.status_code == 409
    invalid = supervisor_api.post(
        f"/api/supervisor/ea-rules/{rule['id']}/publish",
        json={"expected_lifecycle_version": 1, "reason": "not yet validated"},
    )
    assert invalid.status_code == 409


def test_overlapping_active_rules_cannot_be_published(supervisor_api):
    for suffix, start, end in (
        ("A", date(2031, 1, 1), date(2031, 12, 31)),
        ("B", date(2031, 6, 1), date(2032, 5, 31)),
    ):
        payload = _rule_payload(f"EA-OVERLAP-{suffix}")
        payload["effective_from"] = start.isoformat()
        payload["effective_to"] = end.isoformat()
        created = supervisor_api.post("/api/supervisor/ea-rules", json=payload)
        assert created.status_code == 201, created.text
        version = created.json()["id"]
        validation = supervisor_api.post(
            f"/api/supervisor/ea-rules/{version}/validate",
            json={"expected_lifecycle_version": 1, "reason": "checked"},
        )
        assert validation.status_code == 200
        publish = supervisor_api.post(
            f"/api/supervisor/ea-rules/{version}/publish",
            json={"expected_lifecycle_version": 2, "reason": "overlap check"},
        )
        if suffix == "A":
            assert publish.status_code == 200
        else:
            assert publish.status_code == 409
            assert publish.json()["error"]["code"] == "EA_RULE_OVERLAP"
