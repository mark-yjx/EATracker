"""Structured routine choices, translated into the existing ledger contract.

Source-backed attribution is derived on the server. Corrections and unsupported
attribution still require a person's explanation; no financial guard is bypassed.
"""

from pydantic import JsonValue
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.allocations import store
from app.modules.allocations.invariants import (  # noqa: F401 - re-exported for callers
    ROUTINE_ALLOCATION_REASON,
    is_correction,
    require_correction_reason,
)
from app.modules.cases.models import Case
from app.modules.payments.models import ActualPayment
from app.modules.payments.projections import attribution_blockers, identity_fields
from app.modules.payments.source_views import effective_payment
from app.security.policies import require_operations
from app.security.principal import Principal


def source_attribution(db: Session, case: Case, payment: ActualPayment) -> str | None:
    payment = effective_payment(db, payment)
    fields = identity_fields(db, case, [payment])
    matches = [
        field
        for field in fields
        if field["key"] in {"internal_payment_id", "external_reference"}
        and field["status"] == "match"
    ]
    if not matches or attribution_blockers(db, case, [payment]):
        return None
    identities = "; ".join(f"{field['label']}: {field['actual']}" for field in matches)
    return f"Source identifiers match Case #{case.id}. {identities}."


def routine_fields(
    db: Session,
    principal: Principal,
    payment: ActualPayment,
    lines: list[dict[str, JsonValue]],
    reason: str,
    action_code: str | None,
) -> tuple[list[dict[str, JsonValue]], str]:
    normalized = []
    for entered in lines:
        line = dict(entered)
        choice = line.pop("attribution_code", None)
        if choice not in (None, "source_identifier", "supporting_evidence"):
            raise ApiError(422, "ATTRIBUTION_CHOICE_INVALID", "Choose an attribution basis.")
        if choice == "source_identifier":
            case_id = line.get("case_id")
            if not isinstance(case_id, int) or isinstance(case_id, bool):
                raise ApiError(422, "CASE_REQUIRED", "Select an authorised Case.")
            case = db.scalar(
                select(Case).where(
                    Case.id == case_id,
                    Case.operations_team_id == require_operations(principal),
                )
            )
            if case is None:
                raise ApiError(404, "NOT_FOUND", "The Case was not found.")
            evidence = source_attribution(db, case, payment)
            if evidence is None:
                raise ApiError(
                    422,
                    "ATTRIBUTION_EVIDENCE_REQUIRED",
                    "The source does not establish this Case's attribution. "
                    "Select supporting evidence and explain the link.",
                )
            line["attribution"] = evidence
        normalized.append(line)
    # Whether this changes a retained allocation is derived from the ledger, never
    # from action_code: older clients omit it or send null (review of b7db200).
    current = store.read_snapshot(db, principal, payment.id)
    require_correction_reason(current.lines, normalized, reason)
    if action_code is not None and not reason.strip():
        reason = ROUTINE_ALLOCATION_REASON
    return normalized, reason.strip()
