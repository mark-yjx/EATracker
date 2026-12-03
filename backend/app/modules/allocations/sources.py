"""Semantic evidence tokens: a repeated delivery is not a changed payment.

Original deliveries remain immutable. Independent source decisions select an
effective row and acknowledge only the exact reviewed conflicting values.
"""

import hashlib
import json
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.allocations.contracts import SourceSnapshot
from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.payments.models import ActualPayment, ActualPaymentImport, ActualPaymentImportRow
from app.modules.payments.source_views import approved_source, effective_payment


def digest(value: object) -> str:
    return hashlib.sha256(
        json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def _number(value: object) -> str | None:
    if value is None:
        return None
    try:
        number = Decimal(str(value))
        if not number.is_finite():
            return str(value)
        if number == 0:
            return "0"
        result = format(number, "f")
        return result.rstrip("0").rstrip(".") if "." in result else result
    except InvalidOperation:
        return str(value)


def _instant(value: object) -> str | None:
    if value is None:
        return None
    try:
        instant = value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
        if instant.tzinfo is None:
            instant = instant.replace(tzinfo=UTC)
        return instant.astimezone(UTC).isoformat()
    except ValueError:
        return str(value)


def _row_semantics(payload: dict, basis: str) -> dict:
    # The file/email intake retains attribution under business, while the older
    # import endpoint has only the common money/reference fields. Delivery-only
    # provenance must not change the token, but recipient/project/period evidence
    # must: an unchanged amount is not an unchanged payment attribution.
    business = payload.get("business")
    attribution = (
        {
            key: value
            for key, value in business.items()
            if key
            not in {"amount", "currency", "payment_date", "amount_basis", "payment_reference"}
            and value is not None
        }
        if isinstance(business, dict)
        else {}
    )
    semantic = {
        "external_row_id": payload.get("external_row_id"),
        "payment_reference": payload.get("payment_reference"),
        "amount": _number(payload.get("amount")),
        "currency": payload.get("currency"),
        "paid_at": _instant(payload.get("paid_at")),
        "amount_basis": basis,
    }
    # Preserve tokens for existing evidence with no new attribution: deploying
    # the adapter alone must not make every unchanged legacy draft stale.
    reference_type = payload.get("payment_reference_type")
    if reference_type and reference_type != "unknown":
        semantic["payment_reference_type"] = reference_type
    if attribution:
        semantic["attribution"] = attribution
    return semantic


def read_source(db: Session, payment: ActualPayment) -> SourceSnapshot:
    payment = effective_payment(db, payment)
    approved = approved_source(db, payment.id)
    batches = list(
        db.scalars(
            select(ActualPaymentImport).where(
                ActualPaymentImport.operations_team_id == payment.operations_team_id,
                ActualPaymentImport.source_name == payment.source_name,
                ActualPaymentImport.source_reference == payment.source_reference,
            )
        )
    )
    sequences = {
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
    latest = max(
        batches,
        key=lambda batch: (
            sequences.get(str(batch.id), 0),
            _instant(batch.created_at),
            str(batch.id),
        ),
    )
    first_import = db.get(ActualPaymentImport, payment.first_import_id)
    if first_import is None:
        raise ValueError("A canonical payment must retain its original import.")
    # A new delivery cannot silently relabel the canonical payment. The legacy
    # importer hashes row.currency without its batch fallback, so even an outcome
    # labelled duplicate can contain a materially different effective currency.
    currency = payment.currency or first_import.currency
    canonical = _row_semantics(
        {
            **payment.source_payload,
            "external_row_id": payment.external_row_id,
            "payment_reference": payment.payment_reference,
            "amount": payment.amount,
            "currency": currency,
            "paid_at": payment.paid_at,
        },
        payment.amount_basis,
    )
    conflicts = set()
    for row, basis, batch_currency in db.execute(
        select(
            ActualPaymentImportRow, ActualPaymentImport.amount_basis, ActualPaymentImport.currency
        )
        .join(ActualPaymentImport, ActualPaymentImport.id == ActualPaymentImportRow.import_id)
        .where(ActualPaymentImportRow.actual_payment_id == payment.id)
    ):
        submitted = _row_semantics(
            {
                **row.submitted_payload,
                "currency": row.submitted_payload.get("currency") or batch_currency,
            },
            basis,
        )
        if submitted != canonical and (
            approved is None or digest(submitted) not in approved.superseded_hashes
        ):
            conflicts.add(digest(submitted))
    coverage = {
        "period_start": str(latest.period_start) if latest.period_start else None,
        "period_end": str(latest.period_end) if latest.period_end else None,
        "cutoff_at": _instant(latest.cutoff_at),
        "coverage_status": latest.coverage_status,
    }
    token = digest({"row": canonical, "coverage": coverage, "conflicts": sorted(conflicts)})
    amount = Decimal(payment.amount) if payment.amount is not None else None
    issues = []
    if amount is None or not amount.is_finite() or amount <= 0:
        issues.append("positive_payment_required")
    elif len((_number(amount) or "").partition(".")[2]) > 2:
        issues.append("unsupported_precision")
    if currency != "AUD":
        issues.append("unsupported_currency")
    if payment.amount_basis == "unknown":
        issues.append("unknown_amount_basis")
    if conflicts:
        issues.append("source_conflict")
    return SourceSnapshot(
        payment_id=payment.id,
        semantic_token=token,
        amount=amount,
        currency=currency,
        amount_basis=payment.amount_basis,
        usable=not issues,
        issues=tuple(issues),
    )
