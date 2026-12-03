"""Authenticated supervisor-only EA rule management routes."""

from datetime import datetime

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.dependencies import get_current_principal, get_db, get_settings
from app.modules.calculations import supervisor
from app.modules.calculations.supervisor_schemas import (
    CheckpointStatusOut,
    EARuleAction,
    EARuleCreate,
    EARuleLifecycleOut,
    EARuleOut,
    EARuleSupersede,
)
from app.security.principal import Principal

router = APIRouter(prefix="/api/supervisor/ea-rules", tags=["Supervisor EA rules"])


def get_now(request: Request) -> datetime:
    return request.app.state.clock()


@router.get("", response_model=list[EARuleOut])
def list_rules(
    principal: Principal = Depends(get_current_principal), db: Session = Depends(get_db)
) -> list[EARuleOut]:
    result = supervisor.list_rules(db, principal)
    db.commit()
    return result


@router.post("", response_model=EARuleOut, status_code=201)
def create_rule(
    data: EARuleCreate,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> EARuleOut:
    return supervisor.create_rule(db, principal, lambda: now, data)


@router.get("/checkpoint-status", response_model=CheckpointStatusOut)
def checkpoint_status(
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, object]:
    result = supervisor.checkpoint_status(db, principal, settings.checkpoint_storage_mode)
    db.commit()
    return result


@router.get("/{rule_id}", response_model=EARuleOut)
def get_rule(
    rule_id: int,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> EARuleOut:
    result = supervisor.get_rule(db, principal, rule_id)
    db.commit()
    return result


@router.post("/{rule_id}/validate", response_model=EARuleOut)
def validate_rule(
    rule_id: int,
    data: EARuleAction,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> EARuleOut:
    return supervisor.validate_rule(db, principal, lambda: now, rule_id, data)


@router.post("/{rule_id}/publish", response_model=EARuleOut)
def publish_rule(
    rule_id: int,
    data: EARuleAction,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> EARuleOut:
    return supervisor.publish_rule(db, principal, lambda: now, rule_id, data)


@router.post("/{rule_id}/retire", response_model=EARuleOut)
def retire_rule(
    rule_id: int,
    data: EARuleAction,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> EARuleOut:
    return supervisor.retire_rule(db, principal, lambda: now, rule_id, data)


@router.post("/{rule_id}/supersede", response_model=EARuleOut, status_code=201)
def supersede_rule(
    rule_id: int,
    data: EARuleSupersede,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> EARuleOut:
    return supervisor.supersede_rule(db, principal, lambda: now, rule_id, data)


@router.get("/{rule_id}/history", response_model=list[EARuleLifecycleOut])
def rule_history(
    rule_id: int,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> list[EARuleLifecycleOut]:
    result = supervisor.rule_history(db, principal, rule_id)
    db.commit()
    return result
