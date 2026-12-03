"""Effective source projection over immutable originals and approved decisions."""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.payments.models import (
    ActualPayment,
    ActualPaymentImport,
    ActualPaymentImportRow,
    PaymentSourceReview,
)


def approved_source(db: Session, payment_id):
    return db.scalar(
        select(PaymentSourceReview)
        .where(
            PaymentSourceReview.payment_id == payment_id, PaymentSourceReview.status == "approved"
        )
        .order_by(PaymentSourceReview.version.desc())
        .limit(1)
    )


def effective_payment(db: Session, payment: ActualPayment) -> ActualPayment:
    decision = approved_source(db, payment.id)
    if decision is None:
        return payment
    row = db.get(ActualPaymentImportRow, decision.row_id)
    if row is None:
        raise ValueError("Approved source row is missing.")
    batch = db.get(ActualPaymentImport, row.import_id)
    if batch is None:
        raise ValueError("Retained source batch is missing.")
    # This transient projection is never attached to the Session or persisted.
    value = ActualPayment(
        **{column.name: getattr(payment, column.name) for column in ActualPayment.__table__.columns}
    )
    payload = row.submitted_payload
    value.source_payload = payload
    value.amount = payload.get("amount")
    value.currency = payload.get("currency") or batch.currency
    value.amount_basis = batch.amount_basis
    value.payment_reference = payload.get("payment_reference")
    value.paid_at = datetime.fromisoformat(payload["paid_at"]) if payload.get("paid_at") else None
    value.content_sha256 = row.submitted_sha256
    return value


def superseded_row(db: Session, row: ActualPaymentImportRow) -> bool:
    if row.actual_payment_id is None:
        return False
    decision = approved_source(db, row.actual_payment_id)
    if decision is None:
        return False
    from app.modules.allocations.sources import _row_semantics, digest

    batch = db.get(ActualPaymentImport, row.import_id)
    if batch is None:
        raise ValueError("Retained source batch is missing.")
    payload = {
        **row.submitted_payload,
        "currency": row.submitted_payload.get("currency") or batch.currency,
    }
    return digest(_row_semantics(payload, batch.amount_basis)) in decision.superseded_hashes
