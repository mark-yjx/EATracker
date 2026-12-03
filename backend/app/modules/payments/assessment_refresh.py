"""Refresh retained comparisons after a committed business command, never a GET.

The original financial transaction commits before taking reconciliation locks.
Refresh failure cannot turn an already-confirmed allocation into a failed command;
the read projection remains explicitly pending/stale and the next command can retry.
"""

import hashlib
import json
import logging
from contextlib import contextmanager
from datetime import datetime

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.modules.allocations.locking import lock_keys
from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.calculations.models import CalculationResult
from app.modules.cases.models import Case
from app.modules.payments.models import ActualPaymentImport, CaseReconciliationRun
from app.security.policies import require_operations
from app.security.principal import Principal

LOG = logging.getLogger(__name__)
QUEUE = "payment_assessment_refresh"
DEFERRED = "committed_payment_assessment_refresh"


def _discard_on_rollback(db: Session) -> None:
    db.info.pop(QUEUE, None)


def queue_refresh(db: Session, principal: Principal, case_ids, now: datetime) -> None:
    if not case_ids:
        return
    if not db.info.get("assessment_rollback_guard"):
        event.listen(db, "after_rollback", _discard_on_rollback)
        db.info["assessment_rollback_guard"] = True
    queued = db.info.setdefault(QUEUE, {})
    for case_id in case_ids:
        queued[case_id] = (principal, now)


def commit_with_refresh(db: Session) -> None:
    queued = db.info.pop(QUEUE, {})
    db.commit()
    if DEFERRED in db.info:
        db.info[DEFERRED].update(queued)
        return
    _refresh_committed(db, queued)


def _refresh_committed(db: Session, queued: dict) -> None:
    for case_id, (principal, now) in sorted(queued.items()):
        try:
            # A new identity map prevents the committed writer's cached records
            # from concealing a concurrent source or allocation change.
            with Session(bind=db.get_bind()) as current:
                refresh_case(current, principal, case_id, now)
        except Exception:
            LOG.exception("Payment assessment refresh pending for Case %s", case_id)


@contextmanager
def defer_refresh(db: Session):
    """Refresh committed batch changes once per Case, including partial failures.

    Only the derived assessment is deferred. Each financial command still commits
    independently, and reads retain their normal stale-evidence checks.
    """
    if DEFERRED in db.info:
        yield
        return
    db.info[DEFERRED] = {}
    try:
        yield
    finally:
        queued = db.info.pop(DEFERRED)
        db.rollback()  # release writer locks before refreshing in fresh Sessions
        _refresh_committed(db, queued)


def queue_source_refresh(
    db: Session, principal: Principal, source_name: str, source_reference: str, now: datetime
) -> None:
    """Include explicitly referenced Cases and earlier complete/empty coverage.

    A supplementary delivery may not have an allocation yet; that still invalidates
    a prior 'no exception' assessment. It never creates an allocation by inference.
    """
    from app.modules.payments.projections import referenced_payments

    team = require_operations(principal)
    affected = set(
        db.scalars(
            select(CaseReconciliationRun.case_id).where(
                CaseReconciliationRun.operations_team_id == team,
                CaseReconciliationRun.source_name == source_name,
                CaseReconciliationRun.source_reference == source_reference,
            )
        )
    )
    for case in db.scalars(select(Case).where(Case.operations_team_id == team)):
        if case.id not in affected and any(
            p.source_name == source_name and p.source_reference == source_reference
            for p in referenced_payments(db, case)
        ):
            affected.add(case.id)
    queue_refresh(db, principal, affected, now)


def refresh_case(db: Session, principal: Principal, case_id: int, now: datetime) -> None:
    from app.modules.allocations.store import read_snapshot
    from app.modules.payments.projections import (
        latest_source,
        referenced_payments,
        related_payments,
    )
    from app.modules.payments.schemas import ReconciliationCreate
    from app.modules.payments.service import (
        _calculation_matches_case,
        create_reconciliation,
        get_reconciliation,
    )
    from app.modules.review_policy.governance import effective_versions

    team = require_operations(principal)
    # Same first lock as explicit comparisons; two refreshes of the same current
    # inputs create only one retained comparison, including command retries.
    lock_keys(db, [f"case-reconciliation:{team}:{case_id}"])
    case = db.scalar(select(Case).where(Case.id == case_id, Case.operations_team_id == team))
    if case is None or case.deprecated_at is not None:
        return
    review = get_reconciliation(db, principal, case_id, commit=False, include_workflow=False)
    if review.snapshot and not review.snapshot.stale:
        return
    calculation = db.scalar(
        select(CalculationResult)
        .where(CalculationResult.case_id == case_id)
        .order_by(CalculationResult.calculation_version.desc())
        .limit(1)
    )
    if calculation is None or not _calculation_matches_case(calculation, case):
        return
    related = related_payments(db, principal, {case_id})
    payments = related + referenced_payments(db, case)
    sources = {
        source.id: source
        for payment in payments
        if (source := latest_source(db, payment)) is not None
    }
    prior = db.scalar(
        select(CaseReconciliationRun)
        .where(CaseReconciliationRun.case_id == case_id)
        .order_by(CaseReconciliationRun.run_version.desc())
        .limit(1)
    )
    if not related and prior is None:
        return
    if prior:
        previous = db.get(ActualPaymentImport, prior.source_import_id)
        if previous and (source := latest_source(db, previous)) is not None:
            sources[source.id] = source
    # An unlinked, complete file is not evidence that every Case was unpaid.
    if not sources:
        return
    order = {
        entity_id: sequence
        for entity_id, sequence in db.execute(
            select(AuditEvent.entity_id, AuditChainEntry.sequence)
            .join(AuditChainEntry, AuditChainEntry.audit_event_id == AuditEvent.id)
            .where(
                AuditEvent.entity_kind == "payment_import",
                AuditEvent.entity_id.in_([str(key) for key in sources]),
            )
        )
    }
    source = max(
        sources.values(),
        key=lambda item: (order.get(str(item.id), 0), item.created_at, str(item.id)),
    )
    inputs = {
        "case": case.id,
        "case_version": case.version,
        "calculation": calculation.id,
        "source": str(source.id),
        # A committed evidence refresh is keyed by the policies actually in force
        # at its server clock. Scheduled revisions affect this only at activation.
        "policy_versions": effective_versions(db, now),
        "payments": [],
    }
    for payment in sorted(
        {payment.id: payment for payment in payments}.values(), key=lambda p: str(p.id)
    ):
        allocation = read_snapshot(db, principal, payment.id)
        batch = latest_source(db, payment)
        inputs["payments"].append(
            [
                str(payment.id),
                allocation.version,
                allocation.source.semantic_token,
                str(batch.id) if batch else None,
            ]
        )
    fingerprint = hashlib.sha256(json.dumps(inputs, sort_keys=True).encode()).hexdigest()
    create_reconciliation(
        db,
        principal,
        case_id,
        ReconciliationCreate(
            expected_case_version=case.version,
            calculation_result_id=calculation.id,
            expected_currency="AUD",
            source_import_id=source.id,
            reason="Automatic assessment after a committed payment or Case change.",
        ),
        idempotency_key="automatic-assessment:" + fingerprint,
        now=now,
    )
