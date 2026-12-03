"""Database queries for case comments.

Callers load and authorise the case first (cases.service.get_case), so every
query here is already limited to a case the caller's team can see.
"""

from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.modules.comments.models import (
    REACTIONS,
    CaseComment,
    CaseCommentReaction,
    CaseCommentVersion,
)


def get_comment(db: Session, case_id: int, comment_id: int) -> CaseComment | None:
    return db.scalar(
        select(CaseComment).where(CaseComment.id == comment_id, CaseComment.case_id == case_id)
    )


def list_comments(
    db: Session, case_id: int, *, limit: int, offset: int
) -> tuple[list[CaseComment], int]:
    total = (
        db.scalar(
            select(func.count()).select_from(CaseComment).where(CaseComment.case_id == case_id)
        )
        or 0
    )
    items = db.scalars(
        select(CaseComment)
        .where(CaseComment.case_id == case_id)
        .order_by(CaseComment.created_at, CaseComment.id)
        .limit(limit)
        .offset(offset)
    ).all()
    return list(items), total


def replacements(db: Session, comment_ids: list[int]) -> dict[int, int]:
    """Map a withdrawn comment's ID to the ID of the comment that replaced it."""
    if not comment_ids:
        return {}
    rows = db.execute(
        select(CaseComment.replaces_comment_id, CaseComment.id).where(
            CaseComment.replaces_comment_id.in_(comment_ids)
        )
    )
    return {replaced: replacement for replaced, replacement in rows}


def list_versions(db: Session, comment_id: int) -> list[CaseCommentVersion]:
    return list(
        db.scalars(
            select(CaseCommentVersion)
            .where(CaseCommentVersion.comment_id == comment_id)
            .order_by(CaseCommentVersion.version)
        )
    )


def reactions(
    db: Session, comment_ids: list[int], viewer: UUID | None
) -> dict[int, list[tuple[str, int, bool]]]:
    """Per comment: each reaction, its count and whether the viewer gave it, in a fixed order."""
    if not comment_ids:
        return {}
    counts = db.execute(
        select(CaseCommentReaction.comment_id, CaseCommentReaction.reaction, func.count())
        .where(CaseCommentReaction.comment_id.in_(comment_ids))
        .group_by(CaseCommentReaction.comment_id, CaseCommentReaction.reaction)
    ).all()
    mine = set()
    if viewer is not None:
        mine = set(
            db.execute(
                select(CaseCommentReaction.comment_id, CaseCommentReaction.reaction).where(
                    CaseCommentReaction.comment_id.in_(comment_ids),
                    CaseCommentReaction.user_id == viewer,
                )
            ).all()
        )
    result: dict[int, list[tuple[str, int, bool]]] = {}
    for comment_id, reaction, count in sorted(counts, key=lambda row: REACTIONS.index(row[1])):
        result.setdefault(comment_id, []).append((reaction, count, (comment_id, reaction) in mine))
    return result


def get_reaction(
    db: Session, comment_id: int, user_id: UUID, reaction: str
) -> CaseCommentReaction | None:
    return db.scalar(
        select(CaseCommentReaction).where(
            CaseCommentReaction.comment_id == comment_id,
            CaseCommentReaction.user_id == user_id,
            CaseCommentReaction.reaction == reaction,
        )
    )
