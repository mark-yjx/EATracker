"""Read projections of actual evidence, never a second balance or matching store."""

from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.modules.accounts.models import User, UserCapability
from app.modules.allocations import store
from app.modules.allocations.models import AllocationLedgerEntry, AllocationProposalLine
from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.calculations.models import CalculationResult
from app.modules.calculations.schemas import iso_utc
from app.modules.cases.models import Case, CaseAction
from app.modules.imports.models import CaseImportReference
from app.modules.payments.models import ActualPayment, ActualPaymentImport, ActualPaymentImportRow
from app.modules.payments.source_views import effective_payment, superseded_row
from app.security.policies import require_operations
from app.security.principal import Principal


def latest_source(
    db: Session, payment: ActualPayment | ActualPaymentImport
) -> ActualPaymentImport | None:
    batches = list(
        db.scalars(
            select(ActualPaymentImport).where(
                ActualPaymentImport.operations_team_id == payment.operations_team_id,
                ActualPaymentImport.source_name == payment.source_name,
                ActualPaymentImport.source_reference == payment.source_reference,
            )
        )
    )
    order = {
        entity_id: sequence
        for entity_id, sequence in db.execute(
            select(AuditEvent.entity_id, AuditChainEntry.sequence)
            .join(AuditChainEntry, AuditChainEntry.audit_event_id == AuditEvent.id)
            .where(
                AuditEvent.entity_kind == "payment_import",
                AuditEvent.entity_id.in_([str(batch.id) for batch in batches]),
            )
        )
    }
    return (
        max(
            batches,
            key=lambda batch: (
                order.get(str(batch.id), 0),
                iso_utc(batch.created_at),
                str(batch.id),
            ),
        )
        if batches
        else None
    )


def money(amount: Decimal | str | None, currency: str | None) -> dict | None:
    if amount is None or currency is None:
        return None
    return {
        "amount": format(amount, "f") if isinstance(amount, Decimal) else amount,
        "currency": currency,
    }


def related_payments(db: Session, principal: Principal, case_ids: set[int]) -> list[ActualPayment]:
    heads = (
        select(
            AllocationLedgerEntry.payment_id,
            func.max(AllocationLedgerEntry.version).label("version"),
        )
        .group_by(AllocationLedgerEntry.payment_id)
        .subquery()
    )
    return list(
        db.scalars(
            select(ActualPayment)
            .join(AllocationLedgerEntry, AllocationLedgerEntry.payment_id == ActualPayment.id)
            .join(
                heads,
                and_(
                    heads.c.payment_id == AllocationLedgerEntry.payment_id,
                    heads.c.version == AllocationLedgerEntry.version,
                ),
            )
            .join(
                AllocationProposalLine,
                AllocationProposalLine.proposal_id == AllocationLedgerEntry.proposal_id,
            )
            .where(
                ActualPayment.operations_team_id == require_operations(principal),
                AllocationProposalLine.case_id.in_(case_ids),
            )
            .order_by(ActualPayment.id)
        ).unique()
    )


def source_identifiers(payload: dict, reference: str | None = None) -> tuple[set[str], set[str]]:
    """Read only explicitly labelled identities, including normalized file evidence."""
    business = payload.get("business") or {}
    internal = (
        {str(business["internal_payment_id"])} if business.get("internal_payment_id") else set()
    )
    external = {str(business["payment_reference"])} if business.get("payment_reference") else set()
    top = reference if reference is not None else payload.get("payment_reference")
    if top and payload.get("payment_reference_type") == "internal_payment_id":
        internal.add(str(top))
    if top and payload.get("payment_reference_type") == "external_obligation":
        external.add(str(top))
    return internal, external


def referenced_payments(db: Session, case: Case) -> list[ActualPayment]:
    """All explicitly associated evidence, including unallocated other deliveries.

    Conflicting submitted identifiers matter as well as canonical identifiers: a
    delivery that changes A's reference to B must be visible when comparing B.
    Near-case matches are retained for review, never silently treated as zero.
    """
    external = db.scalar(
        select(CaseImportReference.payment_reference).where(
            CaseImportReference.operations_team_id == case.operations_team_id,
            CaseImportReference.case_id == case.id,
        )
    )

    def matches(payload, reference):
        clauses = [
            (payload["payment_reference_type"].as_string() == "internal_payment_id")
            & (func.lower(reference) == case.payment_id.lower()),
            func.lower(payload["business"]["internal_payment_id"].as_string())
            == case.payment_id.lower(),
        ]
        if external:
            clauses.extend(
                [
                    (payload["payment_reference_type"].as_string() == "external_obligation")
                    & (func.lower(reference) == external.lower()),
                    func.lower(payload["business"]["payment_reference"].as_string())
                    == external.lower(),
                ]
            )
        return or_(*clauses)

    candidate_ids = select(ActualPaymentImportRow.actual_payment_id).where(
        matches(
            ActualPaymentImportRow.submitted_payload,
            ActualPaymentImportRow.submitted_payload["payment_reference"].as_string(),
        ),
    )
    candidates = list(
        db.scalars(
            select(ActualPayment)
            .where(
                ActualPayment.operations_team_id == case.operations_team_id,
                or_(
                    matches(ActualPayment.source_payload, ActualPayment.payment_reference),
                    ActualPayment.id.in_(candidate_ids),
                ),
            )
            .order_by(ActualPayment.id)
        )
    )

    def current_match(payload):
        business = payload.get("business") or {}
        reference = (payload.get("payment_reference") or "").casefold()
        return (
            payload.get("payment_reference_type") == "internal_payment_id"
            and reference == case.payment_id.casefold()
            or (business.get("internal_payment_id") or "").casefold() == case.payment_id.casefold()
            or bool(external)
            and (
                payload.get("payment_reference_type") == "external_obligation"
                and reference == external.casefold()
                or (business.get("payment_reference") or "").casefold() == external.casefold()
            )
        )

    result = []
    for original in candidates:
        payment = effective_payment(db, original)
        if current_match(payment.source_payload) or any(
            current_match(row.submitted_payload) and not superseded_row(db, row)
            for row in db.scalars(
                select(ActualPaymentImportRow).where(
                    ActualPaymentImportRow.actual_payment_id == payment.id,
                    ActualPaymentImportRow.outcome == "conflict",
                )
            )
        ):
            result.append(payment)
    return result


def allocation_totals(db, principal, case_ids, currency, *, exclude_payment=None):
    totals: dict[int, Decimal | None] = {case_id: Decimal(0) for case_id in case_ids}
    dependencies = []
    for payment in related_payments(db, principal, set(case_ids)):
        if payment.id == exclude_payment:
            continue
        snapshot = store.read_snapshot(db, principal, payment.id)
        dependencies.append(
            {
                "payment_id": str(payment.id),
                "version": snapshot.version,
                "source": snapshot.source.semantic_token,
            }
        )
        for line in snapshot.lines:
            if line.case_id not in totals:
                continue
            old = totals[line.case_id]
            totals[line.case_id] = (
                old + line.amount
                if old is not None
                and snapshot.source.currency == currency
                and snapshot.source.usable
                else None
            )
    return totals, dependencies


def expected_money(db: Session, case: Case) -> dict | None:
    result = db.scalar(
        select(CalculationResult)
        .where(CalculationResult.case_id == case.id)
        .order_by(CalculationResult.calculation_version.desc())
        .limit(1)
    )
    if result is None or any(
        getattr(result, key) != getattr(case, key)
        for key in ("approved_hours", "agreed_rate", "work_start_date", "work_end_date")
    ):
        return None
    return money(result.above_ea, "AUD")


def payment_identity_conflicts(db: Session, case: Case, payment: ActualPayment) -> list[str]:
    payment = effective_payment(db, payment)
    internal_values, external_values = source_identifiers(
        payment.source_payload, payment.payment_reference
    )
    issues = []
    if any(value != case.payment_id for value in internal_values):
        issues.append("An explicitly labelled internal Payment ID identifies another obligation.")
    expected = db.scalar(select(CaseImportReference).where(CaseImportReference.case_id == case.id))
    for external in external_values:
        mapping = db.scalar(
            select(CaseImportReference).where(
                CaseImportReference.operations_team_id == case.operations_team_id,
                CaseImportReference.payment_reference == external,
            )
        )
        if (mapping is not None and mapping.case_id != case.id) or (
            expected is not None and expected.payment_reference != external
        ):
            issues.append("The external Payment Reference identifies a different obligation.")
    return issues


def identity_fields(db: Session, case: Case, payments: list[ActualPayment]) -> list[dict]:
    """Compare independently known attribution; money equality proves none of it.

    The Case model does not store an employee identity. Do not confuse its owner
    with the payee, or infer a mismatch solely because the legacy Case has no zID.
    Known Chartfield/project values must, however, be corroborated by each source.
    """
    payments = [effective_payment(db, payment) for payment in payments]
    reference = db.scalar(select(CaseImportReference).where(CaseImportReference.case_id == case.id))
    fields = []
    for key, label, expected in (
        ("ps_code", "PS code", case.ps_code),
        ("chartfield", "Chartfield / project", case.chartfield),
        ("business_reference", "SOW / business reference", case.business_reference),
        ("program", "Program", None),
        ("recipient_zid", "Employee zID (payment recipient)", None),
    ):
        actual_values = {
            str(value)
            for payment in payments
            if (value := (payment.source_payload.get("business") or {}).get(key))
        }
        missing = any(
            not (payment.source_payload.get("business") or {}).get(key) for payment in payments
        )
        actual = ", ".join(sorted(actual_values)) or None
        status = (
            "unknown"
            if not expected or not payments
            else "mismatch"
            if actual_values - {expected}
            else "unknown"
            if missing
            else "match"
        )
        fields.append(
            {
                "key": key,
                "label": label,
                "expected": expected,
                "actual": actual,
                "status": status,
                "explanation": (
                    "Compare recorded Case attribution with every included payment source."
                ),
            }
        )
    for key, label, expected in (
        ("internal_payment_id", "Explicit internal Payment ID", case.payment_id),
        (
            "external_reference",
            "External Payment Reference",
            reference.payment_reference if reference else None,
        ),
    ):
        values = set()
        for payment in payments:
            business = payment.source_payload.get("business") or {}
            explicit = business.get(
                "internal_payment_id" if key == "internal_payment_id" else "payment_reference"
            )
            if explicit:
                values.add(str(explicit))
            if (
                payment.source_payload.get("payment_reference_type")
                == (
                    "internal_payment_id" if key == "internal_payment_id" else "external_obligation"
                )
                and payment.payment_reference
            ):
                values.add(payment.payment_reference)
        fields.append(
            {
                "key": key,
                "label": label,
                "expected": expected,
                "actual": ", ".join(sorted(values)) or None,
                "status": "unknown"
                if not expected or not values
                else "match"
                if values == {expected}
                else "mismatch",
                "explanation": (
                    "Only explicitly typed identifiers are compared; "
                    "internal and external references stay separate."
                ),
            }
        )
    conflicts = [
        issue for payment in payments for issue in payment_identity_conflicts(db, case, payment)
    ]
    if conflicts:
        fields.append(
            {
                "key": "identifier_conflict",
                "label": "Conflicting obligation identifiers",
                "expected": case.payment_id,
                "actual": "Conflicting source identifiers",
                "status": "mismatch",
                "explanation": " ".join(sorted(set(conflicts))),
            }
        )
    return fields


def attribution_blockers(db: Session, case: Case, payments: list[ActualPayment]) -> list[dict]:
    return [
        field
        for field in identity_fields(db, case, payments)
        if (
            field["expected"]
            and field["key"] in {"chartfield", "business_reference"}
            and field["status"] != "match"
        )
        # Older exports have no separate PS Code column. Retain that as unknown;
        # an explicitly supplied conflicting PS code always blocks attribution.
        or field["key"]
        in {"ps_code", "internal_payment_id", "external_reference", "identifier_conflict"}
        and field["status"] == "mismatch"
    ]


def case_progress(
    db: Session,
    principal: Principal,
    case: Case,
    allocated: Decimal,
    *,
    now: datetime | None = None,
) -> dict:
    # Local import prevents the read projection from being a second workflow.
    from app.modules.payments.service import get_reconciliation

    owner = db.get(User, case.owner_user_id)
    has_operations = db.scalar(
        select(UserCapability.user_id).where(
            UserCapability.user_id == case.owner_user_id, UserCapability.capability == "operations"
        )
    )
    owner_needs_assignment = (
        owner is None
        or not owner.active
        or owner.operations_team_id != case.operations_team_id
        or has_operations is None
    )
    action = db.scalar(
        select(CaseAction).where(CaseAction.case_id == case.id, CaseAction.status == "active")
    )
    due = action.deadline if action else getattr(case, "expected_payment_date", None)
    # Source-side follow-up remains visible for archived Cases in the same team.
    reconciliation = get_reconciliation(
        db,
        principal,
        case.id,
        commit=False,
        include_workflow=False,
        source_projection=True,
        now=now or datetime.now(UTC),
    )
    snap = reconciliation.snapshot
    current = bool(snap and not snap.stale)
    matching = "not_compared"
    amount = "not_comparable"
    handling = "none"
    if snap:
        kind = snap.comparison.kind
        matching = (
            "uncertain"
            if not current
            else "conflict"
            if kind == "ambiguous"
            else "missing_data"
            if kind in {"missing", "unknown", "partial"}
            else "matched"
        )
        if current and snap.comparison.variance is not None:
            amount = (
                "accepted_difference"
                if snap.difference_reviewed
                else "agrees"
                if Decimal(snap.comparison.variance.amount) == 0
                else "differs"
            )
        if snap.financial_completion_blockers:
            handling = "needs_evidence"
    if reconciliation.investigation.entries:
        status = reconciliation.investigation.entries[-1].status
        handling = (
            "accepted"
            if status == "accepted_difference" and current
            else "in_review"
            if status == "pending_review"
            else "needs_evidence"
        )
    reconciled = bool(
        case.stage == "Reconciled" and current and snap and snap.financial_completion_eligible
    )
    if reconciled:
        handling = "resolved"
    if reconciliation.assessment is None:
        raise RuntimeError("A timed reconciliation read must include its assessment.")
    return {
        "assessment": reconciliation.assessment.model_dump(mode="json"),
        "case_id": case.id,
        "payment_id": case.payment_id,
        "subject": case.subject,
        "stage": case.stage,
        "allocated_amount": format(allocated, "f"),
        "matching": matching,
        "amount": amount,
        "handling": handling,
        "reconciled": reconciled,
        "archived": case.deprecated_at is not None,
        "owner_display_name": owner.display_name if owner else None,
        "owner_needs_assignment": owner_needs_assignment,
        "original_due_date": iso_utc(due)
        if isinstance(due, datetime)
        else due.isoformat()
        if due
        else None,
    }


def payment_sources(
    db: Session,
    principal: Principal,
    *,
    view: str,
    limit: int,
    offset: int,
    now: datetime | None = None,
) -> dict:
    team_id = require_operations(principal)
    payments = list(
        db.scalars(
            select(ActualPayment)
            .where(ActualPayment.operations_team_id == team_id)
            .order_by(ActualPayment.created_at.desc(), ActualPayment.id)
        )
    )
    items: list[dict[str, Any]] = []
    case_states: dict[int, str] = {}
    for payment in payments:
        payment = effective_payment(db, payment)
        snapshot = store.read_snapshot(db, principal, payment.id)
        batch = latest_source(db, payment)
        if batch is None:
            continue
        cases = []
        for line in snapshot.lines:
            case = db.get(Case, line.case_id)
            if case is not None and case.operations_team_id == team_id:
                cases.append(case_progress(db, principal, case, line.amount, now=now))
        no_exception = (
            snapshot.source.usable
            and snapshot.remaining == 0
            and batch.coverage_status == "complete"
            and bool(cases)
            and all(
                case["assessment"]["state"] in {"no_open_exception", "not_due"}
                and not (case["archived"] and not case["reconciled"])
                and not case["owner_needs_assignment"]
                for case in cases
            )
        )
        if view == "actionable" and no_exception:
            continue
        source_reasons = []
        if not snapshot.source.usable:
            source_reasons.append({"code": "SOURCE_UNUSABLE", "kind": "pending"})
        if batch.coverage_status != "complete":
            source_reasons.append({"code": "COVERAGE_INCOMPLETE", "kind": "pending"})
        if snapshot.remaining is not None and snapshot.remaining > 0:
            source_reasons.append({"code": "UNALLOCATED_BALANCE", "kind": "action"})
        if not cases:
            source_reasons.append({"code": "SOURCE_NOT_LINKED", "kind": "pending"})
        for case in cases:
            case_states[case["case_id"]] = case["assessment"]["state"]
        states = {case["assessment"]["state"] for case in cases}
        source_state = (
            "needs_action"
            if "needs_action" in states or any(r["kind"] == "action" for r in source_reasons)
            else "pending_verification"
            if "pending_verification" in states or source_reasons
            else "no_open_exception"
        )
        items.append(
            {
                "id": str(payment.id),
                "source_name": payment.source_name,
                "source_context": payment.source_reference,
                "amount_basis": payment.amount_basis,
                "coverage_status": batch.coverage_status,
                "currency": snapshot.source.currency,
                "payment_date": payment.paid_at.date().isoformat() if payment.paid_at else None,
                "total_amount": None
                if snapshot.source.amount is None
                else format(snapshot.source.amount, "f"),
                "allocated_amount": format(snapshot.allocated, "f"),
                "unallocated_amount": None
                if snapshot.remaining is None or not snapshot.source.usable
                else format(snapshot.remaining, "f"),
                "usable": snapshot.source.usable,
                "issues": list(snapshot.source.issues),
                "assessment": {"state": source_state, "reasons": source_reasons},
                "cases": cases,
            }
        )
    return {
        "items": items[offset : offset + limit],
        "total": len(items),
        "limit": limit,
        "offset": offset,
        "assessment_counts": {
            state: sum(value == state for value in case_states.values())
            for state in ("needs_action", "pending_verification", "no_open_exception", "not_due")
        },
        "unlinked_sources": sum(not item["cases"] for item in items),
    }
