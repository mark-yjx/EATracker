"""Database queries for payment cases.

Every query is limited to the caller's Operations team. A case that belongs to
another team behaves exactly as if it did not exist (404, not 403).
"""

import re
from collections.abc import Iterable
from datetime import datetime
from uuid import UUID

from sqlalchemy import exists, func, or_, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from app.modules.accounts.models import User, UserCapability
from app.modules.cases.models import Case, CaseBlocker, IdempotencyKey
from app.modules.cases.workflow import Stage
from app.modules.imports.models import CaseImportReference
from app.security.principal import Principal

CASE_NUMBER = re.compile(r"#?\s*0*([1-9]\d*)")


def _case_conditions(
    team_id: UUID,
    *,
    q: str | None = None,
    stage: str | None = None,
    owner_user_id: UUID | None = None,
    blocked: bool | None = None,
    deprecated: bool | None = False,
) -> list[ColumnElement[bool]]:
    """Filters for one team's Cases. Deprecated Cases are excluded unless asked for:
    `deprecated=True` keeps only them and `None` keeps both."""
    conditions = [Case.operations_team_id == team_id]
    if deprecated is not None:
        conditions.append(
            Case.deprecated_at.is_not(None) if deprecated else Case.deprecated_at.is_(None)
        )
    if q and q.strip():
        # Escape LIKE wildcards so the text is matched literally.
        text = q.strip().lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        like = f"%{text}%"
        matches = [
            func.lower(Case.payment_id).like(like, escape="\\"),
            func.lower(Case.business_reference).like(like, escape="\\"),
            func.lower(Case.subject).like(like, escape="\\"),
            # The Payment Reference a Case was imported with, as typed in the file.
            exists().where(
                CaseImportReference.case_id == Case.id,
                func.lower(CaseImportReference.payment_reference).like(like, escape="\\"),
            ),
        ]
        # Lists show Cases as "#12": "#12" (or "12") also finds Case 12 itself.
        number = CASE_NUMBER.fullmatch(q.strip())
        if number and len(number.group(1)) <= 9:
            matches.append(Case.id == int(number.group(1)))
        conditions.append(or_(*matches))
    if stage:
        conditions.append(Case.stage == stage)
    if owner_user_id is not None:
        conditions.append(Case.owner_user_id == owner_user_id)
    if blocked is not None:
        has_open_blocker = exists().where(
            CaseBlocker.case_id == Case.id, CaseBlocker.resolved_at.is_(None)
        )
        conditions.append(has_open_blocker if blocked else ~has_open_blocker)
    return conditions


def can_view_deprecated(principal: Principal) -> bool:
    """Only Supervisors may read an Archived Case (EA-57; owner decision
    kept for Phase 3 Archive on 30 October 2026)."""
    return "case_supervisor" in principal.capabilities


def eligible_owners(db: Session, team_id: UUID, user_ids: Iterable[UUID]) -> dict[UUID, bool]:
    """Whether each user may still own this team's Cases (Phase 3 R29).

    Eligible means an active account that still holds Operations access in the same
    team. Anyone else needs a Supervisor handover ("Needs assignment"); the Case keeps
    its recorded owner until that explicit transfer.
    """
    ids = set(user_ids)
    if not ids:
        return {}
    eligible = set(
        db.scalars(
            select(User.id)
            .join(UserCapability, UserCapability.user_id == User.id)
            .where(
                User.id.in_(ids),
                User.active.is_(True),
                User.operations_team_id == team_id,
                UserCapability.capability == "operations",
            )
        )
    )
    return {user_id: user_id in eligible for user_id in ids}


def get_case(
    db: Session,
    team_id: UUID,
    case_id: int,
    *,
    lock: bool = False,
    include_deprecated: bool = False,
) -> Case | None:
    """One team Case. A Deprecated Case is read-only and hidden unless the caller
    asks for it, so every write path treats it as not found."""
    stmt = select(Case).where(Case.id == case_id, Case.operations_team_id == team_id)
    if not include_deprecated:
        stmt = stmt.where(Case.deprecated_at.is_(None))
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    return db.scalar(stmt)


def get_blocker(db: Session, case_id: int, blocker_id: int) -> CaseBlocker | None:
    return db.scalar(
        select(CaseBlocker).where(CaseBlocker.id == blocker_id, CaseBlocker.case_id == case_id)
    )


def find_idempotency_key(
    db: Session, user_id: UUID, operation: str, key: str
) -> IdempotencyKey | None:
    return db.scalar(
        select(IdempotencyKey).where(
            IdempotencyKey.user_id == user_id,
            IdempotencyKey.operation == operation,
            IdempotencyKey.key == key,
        )
    )


def list_cases(
    db: Session,
    team_id: UUID,
    *,
    q: str | None = None,
    stage: str | None = None,
    owner_user_id: UUID | None = None,
    blocked: bool | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[Case], int]:
    conditions = _case_conditions(
        team_id, q=q, stage=stage, owner_user_id=owner_user_id, blocked=blocked
    )
    total = db.scalar(select(func.count()).select_from(Case).where(*conditions)) or 0
    items = db.scalars(
        select(Case)
        .where(*conditions)
        .order_by(Case.updated_at.desc(), Case.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return list(items), total


def list_deprecated(
    db: Session, team_id: UUID, *, q: str | None = None, limit: int = 50, offset: int = 0
) -> tuple[list[Case], int]:
    conditions = _case_conditions(team_id, q=q, deprecated=True)
    total = db.scalar(select(func.count()).select_from(Case).where(*conditions)) or 0
    items = db.scalars(
        select(Case)
        .where(*conditions)
        .order_by(Case.deprecated_at.desc(), Case.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return list(items), total


def list_completed(
    db: Session,
    team_id: UUID,
    *,
    stages: tuple[str, ...],
    paid_from: datetime | None,
    paid_before: datetime | None,
    q: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[Case], int]:
    """Completed Cases by paid instant: `paid_from` inclusive, `paid_before` exclusive."""
    conditions = [*_case_conditions(team_id, q=q), Case.stage.in_(stages)]
    if paid_from is not None:
        conditions.append(Case.paid_at >= paid_from)
    if paid_before is not None:
        conditions.append(Case.paid_at < paid_before)
    total = db.scalar(select(func.count()).select_from(Case).where(*conditions)) or 0
    items = db.scalars(
        select(Case)
        .where(*conditions)
        .order_by(Case.paid_at.is_(None), Case.paid_at.desc(), Case.id.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return list(items), total


def owner_ids(db: Session, team_id: UUID) -> list[UUID]:
    """Owners of this team's cases, including inactive owners and all result pages."""
    return list(
        db.scalars(select(Case.owner_user_id).where(Case.operations_team_id == team_id).distinct())
    )


def summarize_cases(
    db: Session,
    team_id: UUID,
    *,
    q: str | None = None,
    stage: str | None = None,
    owner_user_id: UUID | None = None,
    blocked: bool | None = None,
) -> tuple[int, dict[str, int], int]:
    """Count matching cases, stage facets and blocked cases for one Operations team.

    Facet counts retain all filters except their own dimension: stage counts omit
    the selected stage, while blocked_count omits the selected blocked filter.
    This lets a filtered workspace show useful distributions instead of a single
    non-zero stage or a blocked count of only zero/one.
    """
    total_conditions = _case_conditions(
        team_id, q=q, stage=stage, owner_user_id=owner_user_id, blocked=blocked
    )
    stage_conditions = _case_conditions(team_id, q=q, owner_user_id=owner_user_id, blocked=blocked)
    blocked_conditions = _case_conditions(team_id, q=q, stage=stage, owner_user_id=owner_user_id)

    total = db.scalar(select(func.count()).select_from(Case).where(*total_conditions)) or 0
    grouped = db.execute(
        select(Case.stage, func.count()).where(*stage_conditions).group_by(Case.stage)
    ).all()
    stage_counts = {stage_name.value: 0 for stage_name in Stage}
    stage_counts.update({str(stage_name): count for stage_name, count in grouped})
    has_open_blocker = exists().where(
        CaseBlocker.case_id == Case.id, CaseBlocker.resolved_at.is_(None)
    )
    blocked_count = (
        db.scalar(
            select(func.count()).select_from(Case).where(*blocked_conditions, has_open_blocker)
        )
        or 0
    )
    return total, stage_counts, blocked_count
