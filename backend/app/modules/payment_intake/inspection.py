"""Conservative file-first suggestions using the same parser as the final preview."""

import hashlib

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.modules.payment_intake import service, template
from app.modules.payment_intake.models import PaymentIntakeBatch
from app.modules.payment_intake.schemas import FileInspectionOut, FileUploadIn
from app.security.policies import require_operations
from app.security.principal import Principal

FIELDS = {"currency": "Currency", "period_start": "Period start", "period_end": "Period end"}


def inspect_file(db: Session, principal: Principal, data: FileUploadIn) -> FileInspectionOut:
    team_id = require_operations(principal)
    records = service._read(data)
    rows = [template.interpret(record, default_currency=None) for record in records]
    detected: dict[str, str] = {}
    review: dict[str, str] = {}
    for field, label in FIELDS.items():
        values = {row.values.get(field) for row in rows}
        if any(field in row.errors for row in rows):
            review[field] = f"{label} contains an invalid value. Check the file and preview errors."
        elif not rows or values == {None}:
            review[field] = f"{label} is missing from the file."
        elif None in values:
            review[field] = f"{label} is missing from some rows; no shared value was assumed."
        elif len(values) != 1:
            review[field] = f"{label} differs between rows; no shared value was assumed."
        else:
            detected[field] = next(value for value in values if value is not None)
    # An identical previously recorded file keeps its source identity even if renamed.
    # Multiple prior identities require a human choice, never an arbitrary database row.
    digest = hashlib.sha256(data.content()).hexdigest()
    prior = set(
        db.execute(
            select(PaymentIntakeBatch.source_name, PaymentIntakeBatch.source_context).where(
                PaymentIntakeBatch.operations_team_id == team_id,
                PaymentIntakeBatch.source_sha256 == digest,
                PaymentIntakeBatch.status == "confirmed",
            )
        ).all()
    )
    previous = None
    if len(prior) == 1:
        name, context = next(iter(prior))
        previous = {"source_name": name, "source_context": context}
    elif len(prior) > 1:
        review["source_name"] = (
            "This file has multiple recorded source names. Choose the original source."
        )
    return FileInspectionOut(
        file_name=data.file_name.replace("\\", "/").rsplit("/", 1)[-1],
        row_count=len(rows),
        detected=detected,
        needs_review=review,
        previous_source=previous,
    )
