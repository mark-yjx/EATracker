"""Database queries for EA rule selection and calculation history."""

from datetime import date

from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.modules.audit.models import AuditChainEntry, CheckpointOutbox
from app.modules.calculations.models import (
    CalculationResult,
    CalculationRuleVersion,
    EARuleLifecycleEvent,
)


def _eligible_rule_filter():
    latest = aliased(EARuleLifecycleEvent)
    later = aliased(EARuleLifecycleEvent)
    has_lifecycle = exists(
        select(1).where(EARuleLifecycleEvent.rule_id == CalculationRuleVersion.id)
    )
    has_later = exists(
        select(1).where(
            later.rule_id == latest.rule_id,
            later.lifecycle_version > latest.lifecycle_version,
        )
    )
    anchored_publication = exists(
        select(1)
        .select_from(latest)
        .join(AuditChainEntry, AuditChainEntry.audit_event_id == latest.audit_event_id)
        .join(CheckpointOutbox, CheckpointOutbox.chain_sequence == AuditChainEntry.sequence)
        .where(
            latest.rule_id == CalculationRuleVersion.id,
            latest.action == "published",
            ~has_later,
            CheckpointOutbox.status == "anchored",
        )
    )
    return or_(~has_lifecycle, anchored_publication)


def list_rules(db: Session) -> list[CalculationRuleVersion]:
    return list(
        db.scalars(
            select(CalculationRuleVersion)
            .order_by(CalculationRuleVersion.effective_from, CalculationRuleVersion.id)
            .where(_eligible_rule_filter())
        )
    )


def covering_rules(db: Session, start: date, end: date) -> list[CalculationRuleVersion]:
    return list(
        db.scalars(
            select(CalculationRuleVersion)
            .where(
                _eligible_rule_filter(),
                CalculationRuleVersion.effective_from <= start,
                CalculationRuleVersion.effective_to >= end,
            )
            .order_by(CalculationRuleVersion.effective_from, CalculationRuleVersion.id)
        )
    )


def overlapping_rules(db: Session, start: date, end: date) -> list[CalculationRuleVersion]:
    return list(
        db.scalars(
            select(CalculationRuleVersion)
            .where(
                _eligible_rule_filter(),
                CalculationRuleVersion.effective_from <= end,
                CalculationRuleVersion.effective_to >= start,
            )
            .order_by(CalculationRuleVersion.effective_from, CalculationRuleVersion.id)
        )
    )


def next_version(db: Session, case_id: int) -> int:
    latest = db.scalar(
        select(func.max(CalculationResult.calculation_version)).where(
            CalculationResult.case_id == case_id
        )
    )
    return (latest or 0) + 1


def list_results(db: Session, case_id: int) -> list[CalculationResult]:
    return list(
        db.scalars(
            select(CalculationResult)
            .where(CalculationResult.case_id == case_id)
            .order_by(CalculationResult.calculation_version.desc())
        )
    )
