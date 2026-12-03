"""Versioned configuration and conservative server-side review evaluation."""

import hashlib
import json
from datetime import UTC, datetime
from decimal import Decimal
from typing import cast

from sqlalchemy import Integer, select, text
from sqlalchemy import cast as sql_cast
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.audit.models import AuditEvent
from app.modules.audit.schemas import AuditEventOut
from app.modules.audit.service import append_event
from app.modules.auth.ports import Clock
from app.modules.cases import queries as case_queries
from app.modules.payments import service as payment_service
from app.modules.review_policy.cutover import require_legacy_write_allowed
from app.modules.review_policy.effective import effective_row, require_no_pending_revision
from app.modules.review_policy.models import ReviewPolicyRevision
from app.modules.review_policy.schemas import (
    AmountBasis,
    PolicyConfirmation,
    ReviewBoundary,
    ReviewEvaluationOut,
    ReviewPolicyOut,
    ReviewPolicyPermissions,
    ReviewPolicyThresholdUpdate,
)
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal


def _latest(db: Session) -> ReviewPolicyRevision | None:
    return db.scalar(
        select(ReviewPolicyRevision).order_by(ReviewPolicyRevision.version.desc()).limit(1)
    )


def _audit_reference(db: Session, revision: ReviewPolicyRevision) -> str | None:
    event_id = db.scalar(
        select(AuditEvent.id)
        .where(
            AuditEvent.entity_kind == "review_policy",
            AuditEvent.entity_id == str(revision.version),
            AuditEvent.operations_team_id.is_(None),
        )
        .order_by(AuditEvent.occurred_at.desc(), AuditEvent.id.desc())
        .limit(1)
    )
    return str(event_id) if event_id is not None else None


def _policy_out(
    db: Session, principal: Principal, revision: ReviewPolicyRevision | None
) -> ReviewPolicyOut:
    can_edit = "account_admin" in principal.capabilities
    if revision is None:
        return ReviewPolicyOut(
            version=0,
            confirmed=False,
            amount_basis=None,
            currency=None,
            threshold=None,
            boundary=None,
            permissions=ReviewPolicyPermissions(can_edit=False),
            updated_at=None,
            updated_by=None,
            audit_reference=None,
        )
    names = AccountReader(db).display_names({revision.changed_by_user_id})
    return ReviewPolicyOut(
        version=revision.version,
        confirmed=revision.confirmed,
        amount_basis=cast(AmountBasis | None, revision.amount_basis),
        currency=revision.currency,
        threshold=revision.threshold,
        boundary=cast(ReviewBoundary | None, revision.boundary),
        permissions=ReviewPolicyPermissions(can_edit=can_edit and revision.confirmed),
        updated_at=revision.created_at,
        updated_by=names.get(revision.changed_by_user_id),
        audit_reference=_audit_reference(db, revision),
    )


def read_policy(db: Session, principal: Principal, now: datetime | None = None) -> ReviewPolicyOut:
    if "account_admin" not in principal.capabilities:
        require_operations(principal)
    return _policy_out(
        db, principal, effective_row(db, ReviewPolicyRevision, now or datetime.now(UTC))
    )


def list_policy_history(
    db: Session, principal: Principal, *, limit: int = 100, offset: int = 0
) -> list[AuditEventOut]:
    require_capability(principal, "account_admin")
    if not 1 <= limit <= 200 or offset < 0:
        raise ValueError("Invalid review policy history pagination.")
    rows = db.scalars(
        select(AuditEvent)
        .where(
            AuditEvent.entity_kind == "review_policy",
            AuditEvent.operations_team_id.is_(None),
        )
        .order_by(AuditEvent.occurred_at, sql_cast(AuditEvent.entity_id, Integer), AuditEvent.id)
        .limit(limit)
        .offset(offset)
    )
    return [AuditEventOut.model_validate(row) for row in rows]


def _payload_hash(payload: PolicyConfirmation | ReviewPolicyThresholdUpdate, actor_id) -> str:
    payload_values = payload.model_dump(mode="json")
    # Decimal values such as 100 and 100.00 have the same business meaning.
    # Hash a fixed-scale representation so a client can safely replay a request
    # after serialising the same amount differently.
    payload_values["threshold"] = format(payload.threshold.quantize(Decimal("0.01")), "f")
    canonical = {
        "actor_user_id": str(actor_id),
        "payload": payload_values,
    }
    encoded = json.dumps(canonical, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _revision_for_submission(db: Session, submission_id: str) -> ReviewPolicyRevision | None:
    return db.scalar(
        select(ReviewPolicyRevision).where(ReviewPolicyRevision.submission_id == submission_id)
    )


def _write_revision(
    db: Session,
    principal: Principal,
    clock: Clock,
    *,
    payload: PolicyConfirmation | ReviewPolicyThresholdUpdate,
    confirmed: bool,
    amount_basis: str | None,
    currency: str | None,
    threshold: Decimal | None,
    boundary: str | None,
    confirmation_reference: str | None,
    effective_at: datetime | None = None,
    preview_id: str | None = None,
    commit: bool = True,
    publication_required: bool = False,
) -> ReviewPolicyOut:
    require_capability(principal, "account_admin")
    now = clock()
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("Application clock must return a timezone-aware timestamp.")
    now = now.astimezone(UTC)
    request_hash = _payload_hash(payload, principal.user_id)
    try:
        if db.bind is not None and db.bind.dialect.name == "postgresql":
            db.execute(text("SELECT pg_advisory_xact_lock(724911, 9)"))
        previous_submission = _revision_for_submission(db, payload.submission_id)
        if previous_submission is not None:
            if previous_submission.request_sha256 != request_hash:
                raise ApiError(
                    409,
                    "IDEMPOTENCY_CONFLICT",
                    "This submission ID was already used for different content.",
                )
            return _policy_out(db, principal, previous_submission)

        # Recover an already committed legacy submission after cutover, but
        # never create a new revision through an immediate-write endpoint.
        require_legacy_write_allowed(publication_required)
        latest = _latest(db)
        require_no_pending_revision(latest, now)
        current_version = latest.version if latest else 0
        if isinstance(payload, ReviewPolicyThresholdUpdate) and (
            latest is None or not latest.confirmed
        ):
            raise ApiError(
                409,
                "REVIEW_POLICY_UNCONFIRMED",
                "The review basis and boundary must be confirmed before changing its threshold.",
            )
        if payload.expected_version != current_version:
            raise ApiError(
                409,
                "VERSION_CONFLICT",
                "The review policy changed. Refresh before trying again.",
                details={"current_version": current_version},
            )
        if isinstance(payload, ReviewPolicyThresholdUpdate) and latest is not None:
            amount_basis = latest.amount_basis
            currency = latest.currency
            boundary = latest.boundary
            confirmation_reference = latest.confirmation_reference

        version = current_version + 1
        before = (
            {
                "version": 0,
                "confirmed": False,
                "amount_basis": None,
                "currency": None,
                "threshold": None,
                "boundary": None,
                "confirmation_reference": None,
                "updated_at": None,
                "updated_by_user_id": None,
                "submission_id": None,
            }
            if latest is None
            else {
                "version": latest.version,
                "confirmed": latest.confirmed,
                "amount_basis": latest.amount_basis,
                "currency": latest.currency,
                "threshold": latest.threshold,
                "boundary": latest.boundary,
                "confirmation_reference": latest.confirmation_reference,
                # SQLite drops timezone metadata for DateTime(timezone=True).
                # Audit snapshots require aware timestamps, while this stored
                # value is always written as UTC by this service.
                "updated_at": (
                    latest.created_at
                    if latest.created_at.tzinfo is not None
                    and latest.created_at.utcoffset() is not None
                    else latest.created_at.replace(tzinfo=UTC)
                ),
                "updated_by_user_id": latest.changed_by_user_id,
                "submission_id": latest.submission_id,
            }
        )
        after = {
            "version": version,
            "confirmed": confirmed,
            "amount_basis": amount_basis,
            "currency": currency,
            "threshold": threshold,
            "boundary": boundary,
            "confirmation_reference": confirmation_reference,
            "updated_at": now,
            "updated_by_user_id": principal.user_id,
            "submission_id": payload.submission_id,
            "effective_at": effective_at or now,
            "previous_version": current_version,
            "preview_id": preview_id,
        }
        if latest is not None and all(
            before[key] == after[key]
            for key in (
                "confirmed",
                "amount_basis",
                "currency",
                "threshold",
                "boundary",
                "confirmation_reference",
            )
        ):
            raise ApiError(
                409,
                "POLICY_UNCHANGED",
                "The submitted policy matches the current policy.",
            )

        revision = ReviewPolicyRevision(
            version=version,
            submission_id=payload.submission_id,
            request_sha256=request_hash,
            amount_basis=amount_basis,
            currency=currency,
            threshold=threshold,
            boundary=boundary,
            confirmed=confirmed,
            confirmation_reference=confirmation_reference,
            reason=payload.reason,
            changed_by_user_id=principal.user_id,
            created_at=now,
            effective_at=effective_at or now,
        )
        db.add(revision)
        db.flush()
        append_event(
            db,
            principal,
            lambda: now,
            entity_kind="review_policy",
            entity_id=str(version),
            event_type=(
                "review_policy.configuration_confirmed"
                if isinstance(payload, PolicyConfirmation)
                else "review_policy.threshold_updated"
            ),
            before_values=before,
            after_values=after,
            reason=payload.reason,
        )
        if commit:
            db.commit()
        return _policy_out(db, principal, revision)
    except Exception:
        db.rollback()
        raise


def confirm_policy(
    db: Session,
    principal: Principal,
    clock: Clock,
    payload: PolicyConfirmation,
    *,
    effective_at: datetime | None = None,
    preview_id: str | None = None,
    commit: bool = True,
    publication_required: bool = False,
) -> ReviewPolicyOut:
    """Activate a rule only from a separately confirmed and referenced decision."""
    return _write_revision(
        db,
        principal,
        clock,
        payload=payload,
        confirmed=True,
        amount_basis=payload.amount_basis,
        currency=payload.currency,
        threshold=payload.threshold,
        boundary=payload.boundary,
        confirmation_reference=payload.confirmation_reference,
        effective_at=effective_at,
        preview_id=preview_id,
        commit=commit,
        publication_required=publication_required,
    )


def update_threshold(
    db: Session,
    principal: Principal,
    clock: Clock,
    payload: ReviewPolicyThresholdUpdate,
    *,
    publication_required: bool = False,
) -> ReviewPolicyOut:
    # _write_revision acquires the PostgreSQL transaction lock before reading
    # the latest version and validates both confirmation and expected_version.
    # Avoid a pre-lock read here: a concurrent writer could make it stale.
    return _write_revision(
        db,
        principal,
        clock,
        payload=payload,
        confirmed=True,
        amount_basis=None,
        currency=None,
        threshold=payload.threshold,
        boundary=None,
        confirmation_reference=None,
        publication_required=publication_required,
    )


def evaluate_case(
    db: Session, principal: Principal, case_id: int, now: datetime | None = None
) -> ReviewEvaluationOut:
    team_id = require_operations(principal)
    case = case_queries.get_case(
        db,
        team_id,
        case_id,
        include_deprecated=case_queries.can_view_deprecated(principal),
    )
    if case is None:
        raise ApiError(404, "NOT_FOUND", "The requested case was not found.")
    policy = effective_row(db, ReviewPolicyRevision, now or datetime.now(UTC))
    if policy is None or not policy.confirmed:
        return ReviewEvaluationOut(
            case_id=case.id,
            case_version=case.version,
            configuration_version=policy.version if policy else 0,
            decision="pending_confirmation",
            explanation=(
                "The review threshold is not confirmed. Keep the existing independent-review "
                "requirement in effect."
            ),
            evaluated_amount=None,
            currency=None,
            independent_reviewer=True,
        )

    reconciliation = payment_service.get_reconciliation(db, principal, case_id, commit=False)
    snapshot = reconciliation.snapshot
    comparison_is_current = False
    amount: Decimal | None = None
    if snapshot is not None:
        variance = snapshot.comparison.variance
        expected = snapshot.expected.amount
        actual = snapshot.actual.amount
        comparison_is_current = bool(
            not snapshot.stale
            and snapshot.coverage.status == "complete"
            and variance is not None
            and expected is not None
            and snapshot.expected.basis == "above_ea"
            and actual is not None
            and snapshot.actual.basis == "above_ea"
            and expected.currency == policy.currency
            and actual.currency == policy.currency
            and snapshot.comparison.kind in {"equal", "under", "over", "missing"}
        )
        if comparison_is_current and variance is not None and actual is not None:
            if policy.amount_basis == "absolute_variance":
                amount = abs(Decimal(variance.amount))
            elif policy.amount_basis == "actual_payment_amount":
                amount = Decimal(actual.amount)

    if amount is None:
        return ReviewEvaluationOut(
            case_id=case.id,
            case_version=case.version,
            configuration_version=policy.version,
            decision="required",
            explanation=(
                "A current, complete Above EA comparison in the configured currency is "
                "unavailable; retain the independent-review requirement."
            ),
            evaluated_amount=None,
            currency=policy.currency,
            independent_reviewer=True,
        )

    if policy.threshold is None or policy.boundary is None:
        raise ApiError(
            503,
            "REVIEW_POLICY_INVALID",
            "The confirmed review policy is incomplete. Keep independent review in effect.",
        )
    threshold = Decimal(policy.threshold)
    is_required = (
        amount >= threshold if policy.boundary == "greater_than_or_equal" else amount > threshold
    )
    return ReviewEvaluationOut(
        case_id=case.id,
        case_version=case.version,
        configuration_version=policy.version,
        decision="required" if is_required else "not_required",
        explanation=(
            f"The configured {policy.amount_basis} is {amount} {policy.currency}; "
            f"the threshold is {policy.threshold} {policy.currency} ({policy.boundary})."
        ),
        evaluated_amount=amount,
        currency=policy.currency,
        independent_reviewer=is_required,
    )
