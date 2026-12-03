"""HTTP contract for review policy and case-specific server decisions."""

from datetime import datetime

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.dependencies import (
    get_current_principal,
    get_db,
    get_operations_principal,
    get_settings,
)
from app.modules.audit.schemas import AuditEventOut
from app.modules.review_policy import service
from app.modules.review_policy.schemas import (
    PolicyConfirmation,
    ReviewEvaluationOut,
    ReviewPolicyOut,
    ReviewPolicyThresholdUpdate,
)
from app.security.principal import Principal

policy_router = APIRouter(prefix="/api/review-policy", tags=["Review policy"])
case_review_router = APIRouter(prefix="/api/cases", tags=["Review policy"])


def get_clock(request: Request) -> datetime:
    return request.app.state.clock()


@policy_router.get("", response_model=ReviewPolicyOut)
def read_review_policy(
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
) -> ReviewPolicyOut:
    result = service.read_policy(db, principal, now)
    db.commit()
    return result


@policy_router.get("/history", response_model=list[AuditEventOut])
def read_review_policy_history(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> list[AuditEventOut]:
    result = service.list_policy_history(db, principal, limit=limit, offset=offset)
    db.commit()
    return result


@policy_router.put("/confirmation", response_model=ReviewPolicyOut, deprecated=True)
def confirm_review_policy(
    payload: PolicyConfirmation,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
    settings: Settings = Depends(get_settings),
) -> ReviewPolicyOut:
    return service.confirm_policy(
        db,
        principal,
        lambda: now,
        payload,
        publication_required=settings.policy_publication_required,
    )


@policy_router.put("", response_model=ReviewPolicyOut, deprecated=True)
def update_review_threshold(
    payload: ReviewPolicyThresholdUpdate,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
    settings: Settings = Depends(get_settings),
) -> ReviewPolicyOut:
    return service.update_threshold(
        db,
        principal,
        lambda: now,
        payload,
        publication_required=settings.policy_publication_required,
    )


@case_review_router.get("/{case_id}/review-evaluation", response_model=ReviewEvaluationOut)
def evaluate_case_review(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_clock),
) -> ReviewEvaluationOut:
    result = service.evaluate_case(db, principal, case_id, now)
    db.commit()
    return result
