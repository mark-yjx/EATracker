from datetime import datetime
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.dependencies import get_db, get_operations_principal
from app.modules.accounts.access import AccountReader
from app.modules.audit.models import AuditChainEntry, AuditEvent
from app.modules.audit.schemas import AuditEventOut
from app.modules.cases.router import get_now
from app.modules.payroll import service
from app.modules.payroll.models import PayrollCycle, PayrollSettings
from app.modules.payroll.schemas import (
    CasePayrollOut,
    CycleAssignment,
    CycleOut,
    CycleWrite,
    PayrollHistoryOut,
    SettingsOut,
    SettingsWrite,
)
from app.security.policies import require_operations
from app.security.principal import Principal

router = APIRouter(prefix="/api/payroll", tags=["Payroll reminders"])


@router.get("/settings", response_model=SettingsOut)
def read_settings(
    principal: Principal = Depends(get_operations_principal), db: Session = Depends(get_db)
):
    result = service.settings_out(db.get(PayrollSettings, require_operations(principal)))
    db.commit()
    return result


@router.put("/settings", response_model=SettingsOut)
def write_settings(
    data: SettingsWrite,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return service.save_settings(db, principal, data, now)


@router.get("/cycles", response_model=list[CycleOut])
def list_cycles(
    principal: Principal = Depends(get_operations_principal), db: Session = Depends(get_db)
):
    result = [
        service.cycle_out(row)
        for row in db.scalars(
            select(PayrollCycle)
            .where(PayrollCycle.operations_team_id == require_operations(principal))
            .order_by(PayrollCycle.cutoff.desc(), PayrollCycle.id)
        )
    ]
    db.commit()
    return result


@router.put("/cycles/{cycle_id}", response_model=CycleOut)
def write_cycle(
    cycle_id: UUID,
    data: CycleWrite,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return service.save_cycle(db, principal, cycle_id, data, now)


@router.get("/history/{entity_id}", response_model=list[PayrollHistoryOut])
def history(
    entity_id: UUID,
    limit: int = Query(100, ge=1, le=200),
    offset: int = Query(0, ge=0),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
):
    # Chain order stays deterministic even when configuration writes share a timestamp.
    result = list(
        db.scalars(
            select(AuditEvent)
            .join(AuditChainEntry, AuditChainEntry.audit_event_id == AuditEvent.id)
            .where(
                AuditEvent.entity_kind == "payroll",
                AuditEvent.entity_id == str(entity_id),
                AuditEvent.operations_team_id == require_operations(principal),
            )
            .order_by(AuditChainEntry.sequence.desc())
            .limit(limit)
            .offset(offset)
        )
    )
    names = AccountReader(db).display_names({event.actor_user_id for event in result})
    response = [
        PayrollHistoryOut(
            **AuditEventOut.model_validate(event).model_dump(),
            actor_name=names.get(event.actor_user_id) or "Former colleague",
        )
        for event in result
    ]
    db.commit()
    return response


@router.get("/cases/{case_id}", response_model=CasePayrollOut)
def case_payroll(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    result = service.read_case(db, principal, case_id, now)
    db.commit()
    return result


@router.put("/cases/{case_id}", response_model=CasePayrollOut)
def select_cycle(
    case_id: int,
    data: CycleAssignment,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    return service.assign_cycle(db, principal, case_id, data, now)
