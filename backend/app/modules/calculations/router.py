"""Authenticated HTTP endpoints for rules and Above EA calculation history."""

from datetime import datetime

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from app.core.dependencies import get_db, get_operations_principal
from app.modules.calculations import service
from app.modules.calculations.schemas import (
    CalculationCreate,
    CalculationOut,
    CalculationRuleOut,
)
from app.security.principal import Principal

rule_router = APIRouter(prefix="/api/calculation-rules", tags=["Calculations"])
calculation_router = APIRouter(prefix="/api/cases", tags=["Calculations"])


def get_now(request: Request) -> datetime:
    return request.app.state.clock()


@rule_router.get("", response_model=list[CalculationRuleOut])
def list_rules(
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> list[CalculationRuleOut]:
    result = service.list_rule_versions(db, principal)
    db.commit()
    return result


@calculation_router.post("/{case_id}/calculations", response_model=CalculationOut, status_code=201)
def calculate_case(
    case_id: int,
    data: CalculationCreate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CalculationOut:
    return service.calculate(db, principal, case_id, data.expected_version, now=now)


@calculation_router.get("/{case_id}/calculations", response_model=list[CalculationOut])
def list_case_calculations(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> list[CalculationOut]:
    result = service.list_calculations(db, principal, case_id)
    db.commit()
    return result
