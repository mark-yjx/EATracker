"""Frozen previews and publication over existing review/late policy histories.

Policy locks precede the audit-chain lock. We only read Case rows: taking Case
locks after the chain lock would deadlock business writers that append audit last.
The shared chain lock keeps audited commits stable during preview validation and
publication. SQLite uses a write transaction. No payment ledger is modified here.
"""

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import cast
from uuid import UUID, uuid4

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.deadlines import SYDNEY
from app.core.errors import ApiError
from app.modules.allocations.locking import begin_write, lock_keys
from app.modules.audit.chain import _serialize_chain_writes
from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.audit.service import append_event
from app.modules.cases import late_payment
from app.modules.cases.models import Case, LatePaymentPolicy
from app.modules.cases.schemas import LatePaymentPolicyIn
from app.modules.cases.workflow import Stage
from app.modules.review_policy import service
from app.modules.review_policy.effective import aware, effective_row, require_no_pending_revision
from app.modules.review_policy.governance_schemas import (
    CatalogOut,
    PolicyKind,
    PolicyRevisionOut,
    PreviewIn,
    PreviewOut,
    PublicationOut,
    PublishIn,
)
from app.modules.review_policy.models import (
    PolicyPreview,
    PolicyPublication,
    PsCodePolicyRevision,
    ReviewPolicyRevision,
)
from app.modules.review_policy.schemas import PolicyConfirmation
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal

MODELS = {
    "review": ReviewPolicyRevision,
    "late_payment": LatePaymentPolicy,
    "ps_code": PsCodePolicyRevision,
}
LOCK_IDS = {"review": 9, "late_payment": 31, "ps_code": 66}
STAGES = [stage.value for stage in Stage]


def _hash(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":"), default=str).encode()
    ).hexdigest()


def _read_access(principal: Principal) -> None:
    if "account_admin" not in principal.capabilities:
        require_operations(principal)


def _clock(now: datetime) -> datetime:
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Policy clock must be timezone-aware.")
    return now.astimezone(UTC)


def _latest(db: Session, kind: str):
    model = MODELS[kind]
    return db.scalar(select(model).order_by(model.version.desc()).limit(1))


def effective_versions(db: Session, now: datetime) -> dict:
    """62 must include these versions in assessment/cache keys; scheduled rows are excluded."""
    return {
        kind: row.version if (row := effective_row(db, model, now)) else 0
        for kind, model in MODELS.items()
    }


def _values(kind: str, row) -> dict:
    if kind == "review":
        return {
            "kind": kind,
            "amount_basis": row.amount_basis if row else None,
            "currency": row.currency if row else None,
            "threshold": format(row.threshold, ".2f") if row and row.threshold else None,
            "boundary": row.boundary if row else None,
            "confirmation_reference": row.confirmation_reference if row else None,
        }
    if kind == "late_payment":
        return {
            "kind": kind,
            "follow_up_after_days": row.follow_up_after_days if row else None,
            "decision_reference": row.decision_reference if row else None,
        }
    return {
        "kind": kind,
        "required_from_stage": row.required_from_stage if row else None,
        "decision_reference": row.decision_reference if row else None,
    }


def _revision(kind: PolicyKind, row, effective_version: int, now: datetime) -> PolicyRevisionOut:
    at = aware(row.effective_at or row.created_at) if row else None
    return PolicyRevisionOut(
        kind=kind,
        version=row.version if row else 0,
        values=_values(kind, row),
        reason=row.reason if row else None,
        created_at=aware(row.created_at) if row else None,
        effective_at=at,
        changed_by_user_id=row.changed_by_user_id if row else None,
        status="unconfigured"
        if row is None
        else "scheduled"
        if at and at > now
        else "effective"
        if row.version == effective_version
        else "superseded",
    )


def catalog(
    db: Session, principal: Principal, now: datetime, *, publication_required: bool = False
) -> CatalogOut:
    _read_access(principal)
    now = _clock(now)
    versions = effective_versions(db, now)
    current, scheduled, latest = [], [], {}
    for kind, model in MODELS.items():
        kind = cast(PolicyKind, kind)
        head = _latest(db, kind)
        latest[kind] = head.version if head else 0
        current.append(_revision(kind, effective_row(db, model, now), versions[kind], now))
        if head and aware(head.effective_at or head.created_at) > now:
            scheduled.append(_revision(kind, head, versions[kind], now))
    return CatalogOut(
        write_mode="preview_required" if publication_required else "compatibility",
        policies=current,
        latest_versions=latest,
        scheduled=scheduled,
        effective_versions=versions,
        permissions={"can_edit": "account_admin" in principal.capabilities},
    )


def history(
    db: Session, principal: Principal, kind: PolicyKind, now: datetime, *, limit: int, offset: int
) -> list[PolicyRevisionOut]:
    _read_access(principal)
    model = MODELS[kind]
    current = effective_row(db, model, now)
    return [
        _revision(kind, row, current.version if current else 0, now)
        for row in db.scalars(
            select(model).order_by(model.version.desc()).limit(limit).offset(offset)
        )
    ]


def ps_code_required(stage: str, required_from_stage: str | None) -> bool:
    return required_from_stage is not None and STAGES.index(stage) >= STAGES.index(
        required_from_stage
    )


def evaluate_ps_code(db: Session, case: Case, now: datetime) -> dict:
    """Versioned input to 62; this does not invent a transition/financial approval rule."""
    row = effective_row(db, PsCodePolicyRevision, now)
    required = ps_code_required(case.stage, row.required_from_stage if row else None)
    return {
        "policy_version": row.version if row else 0,
        "required": required,
        "missing": required and not bool(case.ps_code and case.ps_code.strip()),
        "required_from_stage": row.required_from_stage if row else None,
    }


def _lock(db: Session, kind: str) -> None:
    begin_write(db)
    if db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(724911, :key)"), {"key": LOCK_IDS[kind]})
    _serialize_chain_writes(db)


def _state(db: Session, now: datetime) -> tuple[list[Case], str]:
    cases = list(
        db.scalars(
            select(Case)
            .where(Case.deprecated_at.is_(None), Case.stage.not_in(["Paid", "Reconciled"]))
            .order_by(Case.id)
            .execution_options(populate_existing=True)
        )
    )
    # Audit order catches source corrections, allocations and comparison/calculation
    # changes that do not necessarily increment a Case version. This is deliberately
    # conservative: unrelated financial commits can require another preview.
    sequence = (
        db.scalar(
            select(func.max(AuditChainEntry.sequence))
            .join(AuditEvent, AuditEvent.id == AuditChainEntry.audit_event_id)
            .where(
                AuditEvent.entity_kind.in_(
                    ["case", "ea_rule", "payment_import", "reconciliation", "allocation", "payroll"]
                )
            )
        )
        or 0
    )
    fingerprint = _hash(
        {
            "cases": [
                [case.id, case.version, case.stage, case.ps_code, case.expected_payment_date]
                for case in cases
            ],
            "financial_audit_sequence": sequence,
            "effective_versions": effective_versions(db, now),
            "sydney_day": now.astimezone(SYDNEY).date().isoformat(),
        }
    )
    return cases, fingerprint


def _impact(cases: list[Case], before: dict, after: dict, at: datetime) -> dict:
    kind = after["kind"]
    affected = []
    for case in cases:
        if kind == "ps_code":
            changed = not bool(case.ps_code and case.ps_code.strip()) and (
                ps_code_required(case.stage, before["required_from_stage"])
                != ps_code_required(case.stage, after["required_from_stage"])
            )
        elif kind == "late_payment":
            old = late_payment.evaluate(
                case, late_payment.Policy(0, before["follow_up_after_days"]), at
            )
            new = late_payment.evaluate(
                case, late_payment.Policy(0, after["follow_up_after_days"]), at
            )
            changed = old.state != new.state
        else:
            # Do not duplicate 62's assessment engine or promise an approval outcome.
            changed = True
        if changed:
            affected.append({"case_id": case.id, "case_version": case.version, "stage": case.stage})
    return {
        "evaluated_open_cases": len(cases),
        "affected_open_cases": affected,
        "affected_count": len(affected),
        "basis": "potential_reassessment" if kind == "review" else "rule_state_change",
        "evaluated_at": at.isoformat(),
        "completed_cases_changed": False,
    }


def preview_out(row: PolicyPreview) -> PreviewOut:
    return PreviewOut(
        id=row.id,
        draft_id=row.draft_id,
        draft_version=row.draft_version,
        policy_kind=cast(PolicyKind, row.policy_kind),
        expected_version=row.expected_version,
        before_values=row.before_values,
        proposed_values=row.proposed_values,
        impact=row.impact,
        preview_sha256=row.preview_sha256,
        reason=row.reason,
        created_at=aware(row.created_at),
        expires_at=aware(row.expires_at),
        effective_at=aware(row.effective_at) if row.effective_at else None,
    )


def _draft_head(db: Session, draft_id: UUID) -> PolicyPreview | None:
    return db.scalar(
        select(PolicyPreview)
        .where(PolicyPreview.draft_id == draft_id)
        .order_by(PolicyPreview.draft_version.desc())
        .limit(1)
    )


def create_preview(
    db: Session, principal: Principal, draft_id: UUID, data: PreviewIn, now: datetime
) -> PreviewOut:
    require_capability(principal, "account_admin")
    now = _clock(now)
    kind = data.values.kind
    try:
        begin_write(db)
        lock_keys(db, [f"policy-draft:{draft_id}"])
        _lock(db, kind)
        previous = _draft_head(db, draft_id)
        if previous and previous.actor_user_id != principal.user_id:
            raise ApiError(404, "NOT_FOUND", "The requested policy draft was not found.")
        if previous and previous.policy_kind != kind:
            raise ApiError(
                409, "DRAFT_KIND_CONFLICT", "Create a separate draft for another policy."
            )
        if data.expected_draft_version != (previous.draft_version if previous else 0):
            raise ApiError(409, "DRAFT_VERSION_CONFLICT", "Reload the latest draft before editing.")
        latest = _latest(db, kind)
        version = latest.version if latest else 0
        if data.expected_policy_version != version:
            raise ApiError(
                409, "VERSION_CONFLICT", "The policy changed. Refresh and preview again."
            )
        require_no_pending_revision(latest, now)
        if data.effective_at is not None and data.effective_at <= now:
            raise ApiError(
                422, "POLICY_BACKDATE_FORBIDDEN", "The effective time must be in the future."
            )
        before, after = _values(kind, latest), data.values.model_dump(mode="json")
        if before == after or (
            kind == "late_payment"
            and before["follow_up_after_days"] == after["follow_up_after_days"]
        ):
            raise ApiError(409, "POLICY_UNCHANGED", "The submitted policy is already current.")
        cases, state_hash = _state(db, now)
        row = PolicyPreview(
            id=uuid4(),
            draft_id=draft_id,
            draft_version=data.expected_draft_version + 1,
            policy_kind=kind,
            expected_version=version,
            actor_user_id=principal.user_id,
            before_values=before,
            proposed_values=after,
            impact=_impact(cases, before, after, data.effective_at or now),
            state_sha256=state_hash,
            preview_sha256="",
            reason=data.reason,
            created_at=now,
            expires_at=now + timedelta(minutes=15),
            effective_at=data.effective_at,
        )
        row.preview_sha256 = _hash(
            {
                "id": row.id,
                "draft_version": row.draft_version,
                "actor": principal.user_id,
                "before": before,
                "after": after,
                "state": state_hash,
                "impact": row.impact,
                "reason": data.reason,
                "effective_at": data.effective_at,
            }
        )
        db.add(row)
        db.commit()
        return preview_out(row)
    except Exception:
        db.rollback()
        raise


def read_preview(db: Session, principal: Principal, preview_id: UUID) -> PreviewOut:
    require_capability(principal, "account_admin")
    row = db.get(PolicyPreview, preview_id)
    if row is None or row.actor_user_id != principal.user_id:
        raise ApiError(404, "NOT_FOUND", "The requested policy preview was not found.")
    return preview_out(row)


def _publication_out(row: PolicyPublication) -> PublicationOut:
    return PublicationOut(
        submission_id=row.submission_id,
        preview_id=row.preview_id,
        policy_kind=cast(PolicyKind, row.policy_kind),
        version=row.version,
        effective_at=aware(row.effective_at),
        created_at=aware(row.created_at),
    )


def publish(
    db: Session, principal: Principal, preview_id: UUID, data: PublishIn, now: datetime
) -> PublicationOut:
    require_capability(principal, "account_admin")
    now = _clock(now)
    request_hash = _hash(
        {"actor": principal.user_id, "preview_id": preview_id, **data.model_dump(mode="json")}
    )
    try:
        begin_write(db)
        lock_keys(db, [f"policy-publication:{data.submission_id}"])
        prior = db.get(PolicyPublication, data.submission_id)
        if prior:
            if prior.request_sha256 != request_hash:
                raise ApiError(
                    409, "IDEMPOTENCY_CONFLICT", "This submission ID has different content."
                )
            db.commit()
            return _publication_out(prior)
        row = db.get(PolicyPreview, preview_id)
        if row is None or row.actor_user_id != principal.user_id:
            raise ApiError(404, "NOT_FOUND", "The requested policy preview was not found.")
        lock_keys(db, [f"policy-draft:{row.draft_id}"])
        _lock(db, row.policy_kind)
        if db.scalar(select(PolicyPublication).where(PolicyPublication.preview_id == preview_id)):
            raise ApiError(409, "PREVIEW_ALREADY_PUBLISHED", "Replay the original submission ID.")
        latest = _latest(db, row.policy_kind)
        head = _draft_head(db, row.draft_id)
        _, state_hash = _state(db, now)
        if (
            head is None
            or head.id != row.id
            or row.preview_sha256 != data.preview_sha256
            or aware(row.expires_at) <= now
            or state_hash != row.state_sha256
            or (latest.version if latest else 0) != row.expected_version
        ):
            raise ApiError(
                409, "POLICY_PREVIEW_STALE", "The preview changed or expired. Preview again."
            )
        require_no_pending_revision(latest, now)
        effective_at = aware(row.effective_at) if row.effective_at else now
        if effective_at < now:
            raise ApiError(409, "POLICY_PREVIEW_STALE", "The scheduled time passed. Preview again.")
        values = {key: value for key, value in row.proposed_values.items() if key != "kind"}
        version = row.expected_version + 1
        if row.policy_kind == "review":
            service.confirm_policy(
                db,
                principal,
                lambda: now,
                PolicyConfirmation(
                    expected_version=row.expected_version,
                    submission_id=f"policy-preview:{row.id}",
                    reason=row.reason,
                    **values,
                ),
                effective_at=effective_at,
                preview_id=str(row.id),
                commit=False,
            )
        elif row.policy_kind == "late_payment":
            late_payment.update_policy(
                db,
                principal,
                LatePaymentPolicyIn(
                    expected_version=row.expected_version, reason=row.reason, **values
                ),
                now=now,
                effective_at=effective_at,
                preview_id=str(row.id),
                commit=False,
            )
        else:
            revision = PsCodePolicyRevision(
                version=version,
                **values,
                reason=row.reason,
                changed_by_user_id=principal.user_id,
                created_at=now,
                effective_at=effective_at,
            )
            db.add(revision)
            db.flush()
            append_event(
                db,
                principal,
                lambda: now,
                entity_kind="ps_policy",
                entity_id=str(version),
                event_type="ps_policy.published",
                reason=row.reason,
                before_values={
                    "version": row.expected_version,
                    "required_from_stage": row.before_values["required_from_stage"],
                    "decision_reference": row.before_values["decision_reference"],
                },
                after_values={
                    "version": version,
                    "previous_version": row.expected_version,
                    **values,
                    "preview_id": str(row.id),
                    "effective_at": effective_at,
                    "updated_at": now,
                    "updated_by_user_id": principal.user_id,
                },
            )
        receipt = PolicyPublication(
            submission_id=data.submission_id,
            preview_id=row.id,
            actor_user_id=principal.user_id,
            request_sha256=request_hash,
            policy_kind=row.policy_kind,
            version=version,
            effective_at=effective_at,
            created_at=now,
        )
        db.add(receipt)
        db.commit()
        return _publication_out(receipt)
    except Exception:
        db.rollback()
        raise
