from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.dependencies import get_current_principal, get_db, get_settings
from app.modules.policy_evidence import service
from app.modules.policy_evidence.schemas import (
    BulletinOut,
    BulletinSummaryOut,
    CorrectionIn,
    EvidenceStatusOut,
)
from app.modules.review_policy.router import get_clock
from app.security.principal import Principal

router = APIRouter(prefix="/api/policy-evidence", tags=["Policy evidence"])


@router.get("/status", response_model=EvidenceStatusOut)
def read_status(
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
    settings: Settings = Depends(get_settings),
):
    result = service.status(db, principal, settings, now)
    db.commit()
    return result


@router.get("/bulletins", response_model=list[BulletinSummaryOut])
def list_bulletins(
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
):
    result = service.list_bulletins(db, principal, limit=limit, offset=offset)
    db.commit()
    return result


@router.get("/bulletins/{bulletin_id}", response_model=BulletinOut)
def read_bulletin(
    bulletin_id: UUID,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
):
    result = service.read_bulletin(db, principal, bulletin_id)
    db.commit()
    return result


@router.post("/bulletins/{bulletin_id}/corrections", response_model=BulletinOut, status_code=201)
def correct(
    bulletin_id: UUID,
    data: CorrectionIn,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
):
    return service.correct_bulletin(db, principal, bulletin_id, data.reason, now)
