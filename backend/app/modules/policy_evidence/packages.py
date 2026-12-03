"""Deterministic evidence packages for policy revisions.

A package is rebuilt from the database during verification. If a retained package
no longer matches the rebuilt one, local history changed after it was retained.
"""

import hashlib
import json
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.review_policy.governance import MODELS, _values
from app.modules.review_policy.models import PolicyPreview, PolicyPublication

PACKAGE_FORMAT = "donut-policy-evidence-v1"
AUDIT_KINDS = {"review": "review_policy", "late_payment": "late_policy", "ps_code": "ps_policy"}


def canonical(value: object) -> bytes:
    return json.dumps(
        value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str
    ).encode()


def sha256(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


def instant(value: datetime | None) -> str | None:
    if value is None:
        return None
    value = value if value.tzinfo else value.replace(tzinfo=UTC)
    return value.astimezone(UTC).isoformat(timespec="microseconds")


def revision_key(kind: str, version: int) -> str:
    return f"policy-evidence/{kind}/{version:010d}.json"


def revisions(db: Session) -> list[tuple[str, object]]:
    found: list[tuple[str, object]] = []
    for kind, model in MODELS.items():
        found.extend((kind, row) for row in db.scalars(select(model).order_by(model.version)))
    return found


def _previous(db: Session, kind: str, version: int):
    model = MODELS[kind]
    return db.scalar(select(model).where(model.version == version - 1)) if version > 1 else None


def aggregate_impact(impact: dict | None) -> dict | None:
    """Counts only. Case identifiers, stages and amounts are never published."""
    if not impact:
        return None
    return {
        "basis": impact.get("basis"),
        "evaluated_open_cases": impact.get("evaluated_open_cases"),
        "affected_open_cases": impact.get("affected_count"),
        "evaluated_at": impact.get("evaluated_at"),
    }


def revision_package(db: Session, kind: str, row) -> dict:
    publication = db.scalar(
        select(PolicyPublication).where(
            PolicyPublication.policy_kind == kind, PolicyPublication.version == row.version
        )
    )
    preview = db.get(PolicyPreview, publication.preview_id) if publication else None
    event = db.scalar(
        select(AuditEvent)
        .where(
            AuditEvent.entity_kind == AUDIT_KINDS[kind], AuditEvent.entity_id == str(row.version)
        )
        .order_by(AuditEvent.occurred_at)
        .limit(1)
    )
    entry = (
        db.scalar(select(AuditChainEntry).where(AuditChainEntry.audit_event_id == event.id))
        if event
        else None
    )
    previous = _previous(db, kind, row.version)
    return {
        "package_format": PACKAGE_FORMAT,
        "policy_kind": kind,
        "version": row.version,
        "values": _values(kind, row),
        "previous_version": row.version - 1,
        "previous_values": _values(kind, previous),
        "reason": row.reason,
        "actor_user_id": str(row.changed_by_user_id),
        "recorded_at": instant(row.created_at),
        "effective_at": instant(row.effective_at or row.created_at),
        "publication": None
        if publication is None
        else {
            "submission_id": publication.submission_id,
            "preview_id": str(publication.preview_id),
            "preview_sha256": preview.preview_sha256 if preview else None,
            "aggregate_impact": aggregate_impact(preview.impact if preview else None),
        },
        "audit": None
        if event is None
        else {
            "event_id": str(event.id),
            "event_type": event.event_type,
            "chain_sequence": entry.sequence if entry else None,
            "event_hash": entry.event_hash if entry else None,
        },
        # CF-05 (EA-66) has not delivered personal signatures yet.
        "signature": {"status": "not_available"},
    }
