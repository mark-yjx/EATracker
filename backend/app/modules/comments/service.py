"""Business rules for case comments (EA-12).

Comments are shared by the colleagues of the case's Operations team. Only the
author can correct or withdraw a comment, and nothing is ever overwritten:
each correction and the withdrawal add a row to the comment's version history.

Writes follow the cases module: one transaction with one commit, on the Session
that authentication opened. Each write builds its response first and commits
last, so a failed request has saved nothing and can be retried unchanged.

A comment does not change the case itself, so it does not increase the case
version and adds no event to the case history.
"""

from collections.abc import Iterable
from datetime import datetime
from uuid import UUID

from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.cases import service as cases
from app.modules.cases.service import field_error
from app.modules.comments import queries
from app.modules.comments.models import (
    CREATED,
    EDITED,
    WITHDRAWN,
    CaseComment,
    CaseCommentReaction,
    CaseCommentVersion,
)
from app.modules.comments.schemas import (
    CommentCreate,
    CommentOut,
    CommentUpdate,
    CommentVersionOut,
    ReactionOut,
)
from app.security.principal import Principal

# ---------------- errors ----------------


def _not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "The requested comment was not found.")


def _not_author() -> ApiError:
    return ApiError(
        403, "COMMENT_NOT_AUTHOR", "Only the author can change or withdraw this comment."
    )


def _already_replaced() -> ApiError:
    return ApiError(
        409, "COMMENT_ALREADY_REPLACED", "This withdrawn comment already has a replacement."
    )


def _version_conflict(db: Session, comment: CaseComment, viewer: UUID | None = None) -> ApiError:
    return ApiError(
        409,
        "COMMENT_VERSION_CONFLICT",
        "This comment was changed in another session. Review the latest version, then try again.",
        details={"current": comment_out(db, comment, viewer=viewer).model_dump(mode="json")},
    )


# ---------------- output helpers ----------------


def _display_names(db: Session, user_ids: Iterable[UUID]) -> dict[UUID, str]:
    return AccountReader(db).display_names(set(user_ids))


def comment_out(
    db: Session,
    comment: CaseComment,
    names: dict[UUID, str] | None = None,
    replaced_by: dict[int, int] | None = None,
    *,
    viewer: UUID | None = None,
    reactions: dict[int, list[tuple[str, int, bool]]] | None = None,
) -> CommentOut:
    if names is None:
        names = _display_names(db, [comment.author_user_id])
    if replaced_by is None:
        replaced_by = queries.replacements(db, [comment.id])
    if reactions is None:
        reactions = queries.reactions(db, [comment.id], viewer)
    withdrawn = comment.withdrawn_at is not None
    return CommentOut(
        id=comment.id,
        case_id=comment.case_id,
        body=None if withdrawn else comment.body,
        author_user_id=comment.author_user_id,
        author_display_name=names.get(comment.author_user_id),
        created_at=comment.created_at,
        updated_at=comment.updated_at,
        version=comment.version,
        is_edited=comment.version > (2 if withdrawn else 1),
        is_withdrawn=withdrawn,
        withdrawn_at=comment.withdrawn_at,
        replaces_comment_id=comment.replaces_comment_id,
        replaced_by_comment_id=replaced_by.get(comment.id),
        # A withdrawn comment keeps no visible reactions, as it keeps no visible text.
        reactions=[]
        if withdrawn
        else [
            ReactionOut(reaction=reaction, count=count, reacted=reacted)
            for reaction, count, reacted in reactions.get(comment.id, [])
        ],
    )


# ---------------- read ----------------


def _get_comment(
    db: Session, principal: Principal, case_id: int, comment_id: int, *, read_only: bool = False
) -> CaseComment:
    case = cases.get_case(db, principal, case_id, read_only=read_only)  # 404 unless visible
    comment = queries.get_comment(db, case.id, comment_id)
    if comment is None:
        raise _not_found()
    return comment


def list_comments(
    db: Session, principal: Principal, case_id: int, *, limit: int, offset: int
) -> tuple[list[CommentOut], int]:
    """Comments of one case, oldest first. Withdrawn comments stay in place, without text."""
    case = cases.get_case(db, principal, case_id, read_only=True)
    comments, total = queries.list_comments(db, case.id, limit=limit, offset=offset)
    names = _display_names(db, (c.author_user_id for c in comments))
    replaced_by = queries.replacements(db, [c.id for c in comments if c.withdrawn_at])
    reactions = queries.reactions(db, [c.id for c in comments], principal.user_id)
    return [comment_out(db, c, names, replaced_by, reactions=reactions) for c in comments], total


def list_versions(
    db: Session, principal: Principal, case_id: int, comment_id: int
) -> list[CommentVersionOut]:
    """Every retained state of a comment, oldest first, for any colleague of the team."""
    comment = _get_comment(db, principal, case_id, comment_id, read_only=True)
    versions = queries.list_versions(db, comment.id)
    names = _display_names(db, (v.actor_user_id for v in versions))
    return [
        CommentVersionOut(
            version=v.version,
            kind=v.kind,
            body=v.body,
            actor_user_id=v.actor_user_id,
            actor_display_name=names.get(v.actor_user_id),
            occurred_at=v.occurred_at,
        )
        for v in versions
    ]


# ---------------- write ----------------


def _record_version(
    db: Session, principal: Principal, comment: CaseComment, kind: str, now: datetime
) -> None:
    db.add(
        CaseCommentVersion(
            comment_id=comment.id,
            version=comment.version,
            kind=kind,
            body=None if kind == WITHDRAWN else comment.body,
            actor_user_id=principal.user_id,
            occurred_at=now,
        )
    )
    db.flush()


def add_comment(
    db: Session, principal: Principal, case_id: int, data: CommentCreate, *, now: datetime
) -> CommentOut:
    """Add a comment. Author and time come from the server session."""
    try:
        case = cases.get_case(db, principal, case_id)
        if data.replaces_comment_id is not None:
            replaced = queries.get_comment(db, case.id, data.replaces_comment_id)
            if replaced is None:
                raise field_error("replaces_comment_id", "This comment does not exist on the case.")
            if replaced.author_user_id != principal.user_id:
                raise _not_author()
            if replaced.withdrawn_at is None:
                raise ApiError(
                    409,
                    "COMMENT_NOT_WITHDRAWN",
                    "Only a withdrawn comment can be replaced. Edit the comment instead.",
                )
            if queries.replacements(db, [replaced.id]):
                raise _already_replaced()
        comment = CaseComment(
            case_id=case.id,
            author_user_id=principal.user_id,
            body=data.body,
            created_at=now,
            updated_at=now,
            replaces_comment_id=data.replaces_comment_id,
        )
        db.add(comment)
        db.flush()
        _record_version(db, principal, comment, CREATED, now)
        result = comment_out(db, comment, viewer=principal.user_id)
        db.commit()
        return result
    except IntegrityError:
        # Two replacements for the same withdrawn comment arrived together.
        db.rollback()
        if data.replaces_comment_id is not None:
            raise _already_replaced() from None
        raise
    except Exception:
        db.rollback()
        raise


def update_comment(
    db: Session,
    principal: Principal,
    case_id: int,
    comment_id: int,
    data: CommentUpdate,
    *,
    now: datetime,
) -> CommentOut:
    """Correct or withdraw the caller's own comment, against the version they last saw."""
    try:
        comment = _get_comment(db, principal, case_id, comment_id)
        if comment.author_user_id != principal.user_id:
            raise _not_author()
        if comment.version != data.expected_version:
            raise _version_conflict(db, comment, principal.user_id)
        if comment.withdrawn_at is not None:
            raise ApiError(
                409,
                "COMMENT_WITHDRAWN",
                "A withdrawn comment cannot be changed. Add a replacement comment instead.",
            )
        if data.withdrawn is False:
            raise field_error("withdrawn", "Only true is accepted, to withdraw the comment.")
        if data.withdrawn and data.body is not None:
            raise field_error("body", "Send either a corrected text or the withdrawal, not both.")

        if data.withdrawn:
            comment.withdrawn_at = now
            kind = WITHDRAWN
        elif data.body is None or data.body == comment.body:
            raise ApiError(400, "NO_CHANGES", "Nothing was changed.")
        else:
            comment.body = data.body
            kind = EDITED
        comment.updated_at = now
        try:
            db.flush()  # UPDATE case_comments ... WHERE version = <loaded version>
        except StaleDataError:
            # The author's other session committed between our read and our write.
            db.rollback()
            latest = queries.get_comment(db, case_id, comment_id)
            raise (
                _version_conflict(db, latest, principal.user_id) if latest else _not_found()
            ) from None
        _record_version(db, principal, comment, kind, now)
        result = comment_out(db, comment, viewer=principal.user_id)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise


def set_reaction(
    db: Session,
    principal: Principal,
    case_id: int,
    comment_id: int,
    reaction: str,
    *,
    present: bool,
    now: datetime,
) -> CommentOut:
    """Give (present=True) or take back one reaction. Repeating either request changes nothing.

    Reactions are a light response to a comment. They are not part of the case or
    the comment's retained versions, and they never change either.
    """
    try:
        comment = _get_comment(db, principal, case_id, comment_id)
        if comment.withdrawn_at is not None:
            raise ApiError(
                409, "COMMENT_WITHDRAWN", "A withdrawn comment cannot receive reactions."
            )
        existing = queries.get_reaction(db, comment.id, principal.user_id, reaction)
        if present and existing is None:
            try:
                # Keep authentication and response construction in the same outer transaction.
                with db.begin_nested():
                    db.add(
                        CaseCommentReaction(
                            comment_id=comment.id,
                            user_id=principal.user_id,
                            reaction=reaction,
                            created_at=now,
                        )
                    )
                    db.flush()
            except IntegrityError:
                # Only a confirmed duplicate is an idempotent success. Other constraint
                # failures must reach the error handler rather than report an unsaved reaction.
                if queries.get_reaction(db, comment.id, principal.user_id, reaction) is None:
                    raise
        elif not present and existing is not None:
            db.delete(existing)
            db.flush()
        result = comment_out(db, comment, viewer=principal.user_id)
        db.commit()
        return result
    except Exception:
        db.rollback()
        raise
