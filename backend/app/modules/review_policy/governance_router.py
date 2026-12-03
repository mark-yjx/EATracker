from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.dependencies import get_current_principal, get_db, get_settings
from app.modules.review_policy import governance
from app.modules.review_policy.governance_schemas import (
    CatalogOut,
    PolicyKind,
    PolicyRevisionOut,
    PreviewIn,
    PreviewOut,
    PublicationOut,
    PublishIn,
)
from app.modules.review_policy.router import get_clock
from app.security.principal import Principal

router = APIRouter(prefix="/api/settings/policies", tags=["Settings and policies"])


@router.get("", response_model=CatalogOut)
def read(
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
    settings: Settings = Depends(get_settings),
):
    result = governance.catalog(
        db, principal, now, publication_required=settings.policy_publication_required
    )
    db.commit()
    return result


@router.get("/{kind}/history", response_model=list[PolicyRevisionOut])
def history(
    kind: PolicyKind,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
):
    result = governance.history(db, principal, kind, now, limit=limit, offset=offset)
    db.commit()
    return result


@router.post("/drafts/{draft_id}/preview", response_model=PreviewOut, status_code=201)
def preview(
    draft_id: UUID,
    data: PreviewIn,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
):
    return governance.create_preview(db, principal, draft_id, data, now)


@router.get("/previews/{preview_id}", response_model=PreviewOut)
def read_preview(
    preview_id: UUID,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
):
    result = governance.read_preview(db, principal, preview_id)
    db.commit()
    return result


@router.post("/previews/{preview_id}/publish", response_model=PublicationOut)
def publish(
    preview_id: UUID,
    data: PublishIn,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
):
    return governance.publish(db, principal, preview_id, data, now)
