"""HTTP routes for case comments. Business rules live in service.py.

The routes follow the cases module: shared authentication and database Session,
write routes do not commit (the service commits once), read routes commit once
after the response is ready.
"""

from datetime import datetime
from enum import StrEnum

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.dependencies import get_db, get_operations_principal
from app.modules.cases.router import get_now
from app.modules.comments import service
from app.modules.comments.schemas import (
    CommentCreate,
    CommentListOut,
    CommentOut,
    CommentUpdate,
    CommentVersionOut,
)
from app.security.principal import Principal

router = APIRouter(prefix="/api/cases/{case_id}/comments", tags=["Comments"])


class Reaction(StrEnum):
    THUMBS_UP = "+1"
    THUMBS_DOWN = "-1"
    LAUGH = "laugh"
    HOORAY = "hooray"
    CONFUSED = "confused"
    HEART = "heart"
    ROCKET = "rocket"
    EYES = "eyes"


@router.post("", response_model=CommentOut, status_code=201)
def add_comment(
    case_id: int,
    data: CommentCreate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CommentOut:
    """Add a comment, or replace one of your own withdrawn comments."""
    return service.add_comment(db, principal, case_id, data, now=now)


@router.get("", response_model=CommentListOut)
def list_comments(
    case_id: int,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> CommentListOut:
    items, total = service.list_comments(db, principal, case_id, limit=limit, offset=offset)
    db.commit()
    return CommentListOut(items=items, total=total, limit=limit, offset=offset)


@router.patch("/{comment_id}", response_model=CommentOut)
def update_comment(
    case_id: int,
    comment_id: int,
    data: CommentUpdate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CommentOut:
    """Author only: correct the text, or withdraw with `{"withdrawn": true}`."""
    return service.update_comment(db, principal, case_id, comment_id, data, now=now)


@router.get("/{comment_id}/versions", response_model=list[CommentVersionOut])
def comment_versions(
    case_id: int,
    comment_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> list[CommentVersionOut]:
    """Every retained text of a comment and its withdrawal marker, oldest first."""
    result = service.list_versions(db, principal, case_id, comment_id)
    db.commit()
    return result


@router.put("/{comment_id}/reactions/{reaction}", response_model=CommentOut)
def add_reaction(
    case_id: int,
    comment_id: int,
    reaction: Reaction,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CommentOut:
    """Give a reaction to a comment. Giving it again changes nothing."""
    return service.set_reaction(
        db, principal, case_id, comment_id, reaction.value, present=True, now=now
    )


@router.delete("/{comment_id}/reactions/{reaction}", response_model=CommentOut)
def remove_reaction(
    case_id: int,
    comment_id: int,
    reaction: Reaction,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CommentOut:
    """Take back your own reaction. Taking back one you did not give changes nothing."""
    return service.set_reaction(
        db, principal, case_id, comment_id, reaction.value, present=False, now=now
    )
