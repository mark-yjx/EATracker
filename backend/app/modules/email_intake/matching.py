"""Explainable, read-only Case candidates. Never identify an obligation by money/name."""

from datetime import date

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.modules.cases import queries
from app.modules.cases.models import Case
from app.modules.email_intake.extraction import unique_value
from app.modules.email_intake.schemas import CandidateMatch, ExtractionCandidate
from app.modules.imports.models import CaseImportReference
from app.security.policies import require_operations
from app.security.principal import Principal

MAX_MATCHES = 20


def add_matches(db: Session, principal: Principal, candidate: ExtractionCandidate) -> None:
    team_id = require_operations(principal)
    references = {
        field.suggested
        for field in candidate.fields.get("payment_reference", [])
        if field.suggested is not None
    }
    payment_ids = {
        field.suggested
        for field in candidate.fields.get("internal_payment_id", [])
        if field.suggested is not None
    }
    identity = []
    if references:
        # References keep their letter case (03, R05). A case-only variant is shown as
        # an identity conflict, never as a match and never hidden.
        identity.append(
            func.lower(CaseImportReference.payment_reference).in_(
                {reference.lower() for reference in references}
            )
        )
    if payment_ids:
        identity.append(Case.payment_id.in_(payment_ids))
    attributes = {
        name: unique_value(candidate, name)
        for name in ("business_reference", "chartfield", "work_start_date", "work_end_date")
    }
    if not identity:
        # SOW/ticket, a person or a period alone is not an obligation key. Dates
        # together are one dimension; never count the two endpoints as two keys.
        dimensions = sum(bool(attributes[name]) for name in ("business_reference", "chartfield"))
        dimensions += bool(attributes["work_start_date"] or attributes["work_end_date"])
        if dimensions < 2:
            return
        conditions = []
        for name, value in attributes.items():
            if value:
                compared = date.fromisoformat(value) if name.startswith("work_") else value
                conditions.append(getattr(Case, name) == compared)
        identity = [and_(*conditions)]
    query = (
        select(Case, CaseImportReference.payment_reference)
        .outerjoin(
            CaseImportReference,
            and_(
                CaseImportReference.case_id == Case.id,
                CaseImportReference.operations_team_id == team_id,
            ),
        )
        .where(Case.operations_team_id == team_id, or_(*identity))
        .order_by(Case.id)
        .limit(MAX_MATCHES + 1)
    )
    if not queries.can_view_deprecated(principal):
        query = query.where(Case.deprecated_at.is_(None))
    rows = list(db.execute(query))
    if len(rows) > MAX_MATCHES:
        candidate.issues.append(
            "More than 20 possible Cases; narrow the identifiers before confirming."
        )
    for case, reference in rows[:MAX_MATCHES]:
        evidence: list[str] = []
        conflicts: list[str] = []
        for label, supplied, stored in (
            ("External Payment Reference", references, reference),
            ("Internal Payment ID", payment_ids, case.payment_id),
        ):
            if not supplied:
                continue
            if len(supplied) != 1:
                conflicts.append(f"Several {label} values are present; resolve their meaning.")
            if stored in supplied:
                evidence.append(f"Exact {label}: {stored}")
            elif stored is not None and stored.lower() in {value.lower() for value in supplied}:
                conflicts.append(f"{label} differs from {stored} only by letter case.")
            else:
                conflicts.append(f"{label} does not identify this Case.")
        for name, value in attributes.items():
            if not value:
                if len({v.suggested for v in candidate.fields.get(name, [])}) > 1:
                    conflicts.append(f"Conflicting source {name} values require investigation.")
                continue
            stored = getattr(case, name)
            stored_text = stored.isoformat() if isinstance(stored, date) else stored
            if stored_text == value:
                evidence.append(f"{name}: {value}")
            elif stored_text is not None:
                conflicts.append(f"{name}: source {value}; Case {stored_text}.")
            else:
                candidate.issues.append(f"Case #{case.id} has no {name} to corroborate the source.")
        candidate.matches.append(
            CandidateMatch(
                case_id=case.id,
                payment_id=case.payment_id,
                subject=case.subject,
                evidence=evidence,
                conflicts=conflicts,
            )
        )
    if any(match.conflicts for match in candidate.matches):
        candidate.match_status = "identity_conflict"
    elif len(rows) == 1 and bool(references or payment_ids):
        candidate.match_status = "unique_candidate"
    elif rows:
        candidate.match_status = "candidates"
    if candidate.matches:
        candidate.issues.append(
            "Candidate matches require human confirmation; no Case was updated."
        )
        for name in ("recipient_zid", "program", "payroll_ticket"):
            if name in candidate.fields:
                candidate.issues.append(
                    f"The current Case record cannot corroborate {name}; "
                    "check the original evidence."
                )
