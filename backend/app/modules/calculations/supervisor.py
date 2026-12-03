"""Append-only supervisor management for EA rule revisions."""

from typing import Literal, cast

from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.audit import service as audit_service
from app.modules.audit.models import AuditChainEntry, AuditChainMetadata, CheckpointOutbox
from app.modules.auth.ports import Clock
from app.modules.calculations.models import (
    CalculationRuleVersion,
    EARuleLifecycleEvent,
)
from app.modules.calculations.supervisor_schemas import (
    EARuleAction,
    EARuleCreate,
    EARuleLifecycleOut,
    EARuleOut,
    EARuleSupersede,
)
from app.security.policies import require_capability
from app.security.principal import Principal

RuleAction = Literal["created", "validated", "published", "retired"]
SUPPORTED_FORMULA = "above-ea-v1"
SUPPORTED_ROUNDING = "half-up-cents-v1"


def _rule_or_404(db: Session, rule_id: int, *, lock: bool = False) -> CalculationRuleVersion:
    query = select(CalculationRuleVersion).where(CalculationRuleVersion.id == rule_id)
    if lock:
        query = query.with_for_update()
    rule = db.scalar(query)
    if rule is None:
        raise ApiError(404, "NOT_FOUND", "The requested EA rule was not found.")
    return rule


def _events(db: Session, rule_id: int) -> list[EARuleLifecycleEvent]:
    return list(
        db.scalars(
            select(EARuleLifecycleEvent)
            .where(EARuleLifecycleEvent.rule_id == rule_id)
            .order_by(EARuleLifecycleEvent.lifecycle_version)
        )
    )


def _state(db: Session, rule: CalculationRuleVersion) -> tuple[str, int]:
    latest = db.scalar(
        select(EARuleLifecycleEvent)
        .where(EARuleLifecycleEvent.rule_id == rule.id)
        .order_by(EARuleLifecycleEvent.lifecycle_version.desc())
        .limit(1)
    )
    if latest is None:
        # Existing immutable server-provisioned rules retain their current behavior.
        return "published", 1
    state = {
        "created": "draft",
        "validated": "validated",
        "published": "publish_pending",
        "retired": "retired",
    }[latest.action]
    if latest.action == "published":
        entry_sequence = db.scalar(
            select(AuditChainEntry.sequence).where(
                AuditChainEntry.audit_event_id == latest.audit_event_id
            )
        )
        anchored = (
            db.scalar(
                select(CheckpointOutbox.id).where(
                    CheckpointOutbox.chain_sequence == entry_sequence,
                    CheckpointOutbox.status == "anchored",
                )
            )
            if entry_sequence is not None
            else None
        )
        if anchored is not None:
            state = "published"
    return state, latest.lifecycle_version


def _out(db: Session, rule: CalculationRuleVersion) -> EARuleOut:
    state, version = _state(db, rule)
    return EARuleOut(
        id=rule.id,
        version=rule.version,
        ea_rate=rule.ea_rate,
        effective_from=rule.effective_from,
        effective_to=rule.effective_to,
        business_validation_status=cast(
            Literal["confirmed", "demonstrator", "pending"],
            rule.business_validation_status,
        ),
        source_reference=rule.source_reference,
        formula_version=rule.formula_version,
        rounding_version=rule.rounding_version,
        supersedes_rule_id=rule.supersedes_rule_id,
        lifecycle_state=state,  # type: ignore[arg-type]
        lifecycle_version=version,
        created_at=rule.created_at,
    )


def _latest(db: Session, rule_id: int) -> EARuleLifecycleEvent | None:
    return db.scalar(
        select(EARuleLifecycleEvent)
        .where(EARuleLifecycleEvent.rule_id == rule_id)
        .order_by(EARuleLifecycleEvent.lifecycle_version.desc())
        .limit(1)
    )


def _check_version(db: Session, rule_id: int, expected: int) -> tuple[CalculationRuleVersion, int]:
    rule = _rule_or_404(db, rule_id, lock=True)
    latest = _latest(db, rule.id)
    current = latest.lifecycle_version if latest else 1
    if expected != current:
        raise ApiError(
            409,
            "EA_RULE_VERSION_CONFLICT",
            "This EA rule changed. Reload its latest lifecycle state before trying again.",
            details={"current": _out(db, rule).model_dump(mode="json")},
        )
    return rule, current


def _append_transition(
    db: Session,
    principal: Principal,
    clock: Clock,
    rule: CalculationRuleVersion,
    *,
    action: RuleAction,
    version: int,
    reason: str,
    evidence: dict | None = None,
) -> EARuleLifecycleEvent:
    now = clock()
    if now.tzinfo is None or now.utcoffset() is None:
        raise RuntimeError("The configured server clock must return an aware timestamp.")
    before = _latest(db, rule.id)
    before_state = before.action if before else "legacy"
    after_values = {
        "rate": rule.ea_rate,
        "effective_from": rule.effective_from,
        "effective_to": rule.effective_to,
        "source_reference": rule.source_reference,
        "formula_version": rule.formula_version,
        "rounding_version": rule.rounding_version,
        "validation_status": rule.business_validation_status,
        "lifecycle_state": action,
        "supersedes_rule_id": rule.supersedes_rule_id,
        "expected_lifecycle_version": version,
    }
    audit_event = audit_service.append_event(
        db,
        principal,
        clock,
        entity_kind="ea_rule",
        entity_id=str(rule.id),
        event_type=f"ea_rule.{action}",
        before_values={
            "lifecycle_state": before_state,
            "expected_lifecycle_version": version - 1 if version > 1 else 0,
        },
        after_values=after_values,
        reason=reason,
    )
    event = EARuleLifecycleEvent(
        rule_id=rule.id,
        lifecycle_version=version,
        action=action,
        actor_user_id=principal.user_id,
        audit_event_id=audit_event.id,
        occurred_at=now,
        reason=reason.strip(),
        validation_evidence=evidence,
    )
    db.add(event)
    db.flush()
    return event


def _with_transaction(db: Session, operation):
    try:
        result = operation()
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        raise ApiError(
            409, "EA_RULE_CONFLICT", "The EA rule conflicts with an existing revision."
        ) from None
    except Exception:
        db.rollback()
        raise


def list_rules(db: Session, principal: Principal) -> list[EARuleOut]:
    require_capability(principal, "ea_rule_admin")
    rules = db.scalars(
        select(CalculationRuleVersion).order_by(
            CalculationRuleVersion.effective_from, CalculationRuleVersion.id
        )
    )
    return [_out(db, rule) for rule in rules]


def create_rule(db: Session, principal: Principal, clock: Clock, data: EARuleCreate) -> EARuleOut:
    require_capability(principal, "ea_rule_admin")
    if data.effective_to < data.effective_from:
        raise ApiError(422, "INVALID_EA_RULE", "The effective date range is invalid.")
    if db.scalar(
        select(CalculationRuleVersion.id).where(CalculationRuleVersion.version == data.version)
    ):
        raise ApiError(409, "EA_RULE_CONFLICT", "The EA rule version already exists.")

    def operation():
        rule = CalculationRuleVersion(
            version=data.version,
            ea_rate=data.ea_rate,
            effective_from=data.effective_from,
            effective_to=data.effective_to,
            business_validation_status=data.business_validation_status,
            created_at=clock(),
            source_reference=data.source_reference.strip(),
            formula_version=SUPPORTED_FORMULA,
            rounding_version=SUPPORTED_ROUNDING,
        )
        db.add(rule)
        db.flush()
        _append_transition(
            db, principal, clock, rule, action="created", version=1, reason=data.reason
        )
        return _out(db, rule)

    return _with_transaction(db, operation)


def get_rule(db: Session, principal: Principal, rule_id: int) -> EARuleOut:
    require_capability(principal, "ea_rule_admin")
    return _out(db, _rule_or_404(db, rule_id))


def rule_history(db: Session, principal: Principal, rule_id: int) -> list[EARuleLifecycleOut]:
    require_capability(principal, "ea_rule_admin")
    _rule_or_404(db, rule_id)
    return [
        EARuleLifecycleOut(
            lifecycle_version=item.lifecycle_version,
            action=cast(Literal["created", "validated", "published", "retired"], item.action),
            actor_user_id=str(item.actor_user_id),
            occurred_at=item.occurred_at,
            reason=item.reason,
            validation_evidence=item.validation_evidence,
        )
        for item in _events(db, rule_id)
    ]


def validate_rule(
    db: Session,
    principal: Principal,
    clock: Clock,
    rule_id: int,
    data: EARuleAction,
) -> EARuleOut:
    require_capability(principal, "ea_rule_admin")

    def operation():
        rule, version = _check_version(db, rule_id, data.expected_lifecycle_version)
        state, _ = _state(db, rule)
        if state not in {"draft", "validated"}:
            raise ApiError(409, "EA_RULE_STATE_CONFLICT", "Only a draft EA rule can be validated.")
        issues: list[str] = []
        if rule.ea_rate <= 0 or rule.effective_to < rule.effective_from:
            issues.append("invalid_values")
        if not rule.source_reference:
            issues.append("missing_source")
        if rule.formula_version != SUPPORTED_FORMULA or rule.rounding_version != SUPPORTED_ROUNDING:
            issues.append("unsupported_calculation_contract")
        if issues:
            raise ApiError(
                422, "EA_RULE_INVALID", "The EA rule failed validation.", details={"issues": issues}
            )
        _append_transition(
            db,
            principal,
            clock,
            rule,
            action="validated",
            version=version + 1,
            reason=data.reason,
            evidence={"status": "passed", "checks": ["rate", "dates", "source", "formula"]},
        )
        return _out(db, rule)

    return _with_transaction(db, operation)


def publish_rule(
    db: Session,
    principal: Principal,
    clock: Clock,
    rule_id: int,
    data: EARuleAction,
) -> EARuleOut:
    require_capability(principal, "ea_rule_admin")

    def operation():
        # A per-rule row lock cannot protect the cross-rule date invariant.
        # Serialize publications before reading any lifecycle state, and hold
        # the lock through commit so the next publisher sees pending publication.
        if db.bind is not None and db.bind.dialect.name == "postgresql":
            db.execute(text("SELECT pg_advisory_xact_lock(724911, 8)"))
        rule, version = _check_version(db, rule_id, data.expected_lifecycle_version)
        state, _ = _state(db, rule)
        if state != "validated":
            raise ApiError(
                409, "EA_RULE_STATE_CONFLICT", "Validate the EA rule before publishing it."
            )
        if rule.business_validation_status != "confirmed":
            raise ApiError(
                422, "EA_RULE_REVIEW_REQUIRED", "Only a confirmed EA rule can be published."
            )
        active_rules = db.scalars(select(CalculationRuleVersion)).all()
        for candidate in active_rules:
            if candidate.id == rule.id:
                continue
            candidate_state, _ = _state(db, candidate)
            if candidate_state in {"published", "publish_pending"} and (
                candidate.effective_from <= rule.effective_to
                and candidate.effective_to >= rule.effective_from
            ):
                raise ApiError(
                    409,
                    "EA_RULE_OVERLAP",
                    "The EA rule overlaps an active rule and requires review.",
                )
        _append_transition(
            db,
            principal,
            clock,
            rule,
            action="published",
            version=version + 1,
            reason=data.reason,
        )
        return _out(db, rule)

    return _with_transaction(db, operation)


def retire_rule(
    db: Session,
    principal: Principal,
    clock: Clock,
    rule_id: int,
    data: EARuleAction,
) -> EARuleOut:
    require_capability(principal, "ea_rule_admin")

    def operation():
        rule, version = _check_version(db, rule_id, data.expected_lifecycle_version)
        state, _ = _state(db, rule)
        if state == "retired":
            raise ApiError(409, "EA_RULE_STATE_CONFLICT", "The EA rule is already retired.")
        _append_transition(
            db,
            principal,
            clock,
            rule,
            action="retired",
            version=version + 1,
            reason=data.reason,
        )
        return _out(db, rule)

    return _with_transaction(db, operation)


def supersede_rule(
    db: Session,
    principal: Principal,
    clock: Clock,
    rule_id: int,
    data: EARuleSupersede,
) -> EARuleOut:
    require_capability(principal, "ea_rule_admin")

    def operation():
        old_rule, version = _check_version(db, rule_id, data.expected_lifecycle_version)
        if _state(db, old_rule)[0] == "retired":
            raise ApiError(409, "EA_RULE_STATE_CONFLICT", "A retired EA rule cannot be superseded.")
        if db.scalar(
            select(CalculationRuleVersion.id).where(CalculationRuleVersion.version == data.version)
        ):
            raise ApiError(409, "EA_RULE_CONFLICT", "The EA rule version already exists.")
        new_rule = CalculationRuleVersion(
            version=data.version,
            ea_rate=data.ea_rate,
            effective_from=data.effective_from,
            effective_to=data.effective_to,
            business_validation_status=data.business_validation_status,
            created_at=clock(),
            source_reference=data.source_reference.strip(),
            formula_version=SUPPORTED_FORMULA,
            rounding_version=SUPPORTED_ROUNDING,
            supersedes_rule_id=old_rule.id,
        )
        db.add(new_rule)
        db.flush()
        _append_transition(
            db,
            principal,
            clock,
            old_rule,
            action="retired",
            version=version + 1,
            reason=data.reason,
        )
        _append_transition(
            db,
            principal,
            clock,
            new_rule,
            action="created",
            version=1,
            reason=data.reason,
        )
        return _out(db, new_rule)

    return _with_transaction(db, operation)


def list_lifecycle(db: Session, principal: Principal, rule_id: int) -> list[EARuleLifecycleEvent]:
    require_capability(principal, "ea_rule_admin")
    _rule_or_404(db, rule_id)
    return _events(db, rule_id)


def checkpoint_status(db: Session, principal: Principal, storage_mode: str) -> dict[str, object]:
    require_capability(principal, "ea_rule_admin")
    metadata = db.get(AuditChainMetadata, 1)
    counts = {
        status: int(count)
        for status, count in db.execute(
            select(CheckpointOutbox.status, func.count(CheckpointOutbox.id)).group_by(
                CheckpointOutbox.status
            )
        ).all()
    }
    return {
        "storage_mode": storage_mode,
        "status": (
            "disabled"
            if storage_mode == "disabled"
            else "failed"
            if counts.get("failed", 0)
            else "pending"
            if counts.get("pending", 0)
            else "anchored"
            if counts.get("anchored", 0)
            else "empty"
        ),
        "chain_id": str(metadata.chain_id) if metadata else None,
        "entry_count": sum(int(count) for count in counts.values()),
        "pending_count": int(counts.get("pending", 0)),
        "anchored_count": int(counts.get("anchored", 0)),
        "failed_count": int(counts.get("failed", 0)),
        "status_source": "database_outbox; remote verification requires the verifier command",
    }
