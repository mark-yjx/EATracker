"""Transactional application service for versioned Above EA calculations."""

from datetime import datetime
from decimal import Decimal
from typing import Any, Literal, cast

from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.calculations import queries
from app.modules.calculations.domain import (
    FORMULA_EXPRESSION,
    FORMULA_VERSION,
    ROUNDING_MODE,
    ROUNDING_SCALE,
    ValidationIssue,
    ValidationStatus,
    calculate_above_ea,
)
from app.modules.calculations.models import CalculationResult, CalculationRuleVersion
from app.modules.calculations.schemas import (
    CalculationAmountsOut,
    CalculationFormulaOut,
    CalculationInputOut,
    CalculationIssueOut,
    CalculationOut,
    CalculationRoundingOut,
    CalculationRuleOut,
    CalculationRuleSnapshotOut,
    CalculationStepOut,
    CalculationValidationOut,
)
from app.modules.cases import queries as case_queries
from app.modules.cases import service as case_service
from app.modules.cases.models import Case
from app.modules.payments.assessment_refresh import commit_with_refresh, queue_refresh
from app.security.policies import require_operations
from app.security.principal import Principal


def _not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "The requested case was not found.")


def _version_conflict(db: Session, case: Case, now: datetime) -> ApiError:
    return ApiError(
        409,
        "CASE_VERSION_CONFLICT",
        "This case was changed by someone else. Review the latest version, then try again.",
        details={"current": case_service.case_out(db, case, now=now).model_dump(mode="json")},
    )


def _load_locked_case(
    db: Session, principal: Principal, case_id: int, expected_version: int, now: datetime
) -> Case:
    case = case_queries.get_case(db, require_operations(principal), case_id, lock=True)
    if case is None:
        raise _not_found()
    if case.version != expected_version:
        raise _version_conflict(db, case, now)
    return case


def _select_rule(
    db: Session, case: Case
) -> tuple[CalculationRuleVersion | None, tuple[ValidationIssue, ...]]:
    start, end = case.work_start_date, case.work_end_date
    if start is None or end is None or end < start:
        return None, ()  # the pure calculator supplies the field-level date issue
    overlaps = queries.overlapping_rules(db, start, end)
    covering = [
        rule for rule in overlaps if rule.effective_from <= start and rule.effective_to >= end
    ]
    if len(covering) == 1 and len(overlaps) == 1:
        return covering[0], ()
    if covering:
        return None, (
            ValidationIssue(
                "RULE_CONFLICT",
                "More than one EA rule overlaps the work period and requires review.",
                "work_start_date",
                ValidationStatus.REVIEW_REQUIRED,
            ),
        )
    if overlaps:
        return None, (
            ValidationIssue(
                "CROSS_RULE_PERIOD",
                "The work period crosses EA rule boundaries and requires review.",
                "work_start_date",
                ValidationStatus.REVIEW_REQUIRED,
            ),
        )
    return None, (
        ValidationIssue(
            "MISSING_EA_RATE",
            "No EA rate applies to the work period.",
            "work_start_date",
        ),
    )


def _steps_json(steps) -> list[dict[str, Any]]:
    return [
        {
            "name": step.name,
            "expression": step.expression,
            "operands": step.operands,
            "unrounded_result": step.unrounded_result,
            "rounded_result": step.rounded_result,
        }
        for step in steps
    ]


def _issues_json(issues) -> list[dict[str, str | None]]:
    return [
        {
            "code": issue.code,
            "message": issue.message,
            "field": issue.field,
            "severity": issue.severity.value,
        }
        for issue in issues
    ]


def result_out(row: CalculationResult) -> CalculationOut:
    rule = None
    if row.rule_version_id is not None:
        if (
            row.rule_version is None
            or row.ea_rate is None
            or row.rule_effective_from is None
            or row.rule_effective_to is None
        ):
            raise ValueError("A calculation rule snapshot is incomplete.")
        rule = CalculationRuleSnapshotOut(
            id=row.rule_version_id,
            version=row.rule_version,
            ea_rate=row.ea_rate,
            effective_from=row.rule_effective_from,
            effective_to=row.rule_effective_to,
            business_validation_status=(
                cast(
                    Literal["confirmed", "demonstrator", "pending"],
                    row.rule_business_validation_status,
                )
                if row.rule_business_validation_status is not None
                else None
            ),
        )
    # Older SQLite NUMERIC columns may have coerced very large amounts to REAL.
    # The immutable calculation steps retain exact decimal strings, so use them
    # as the authoritative snapshot values when they are present.
    amount_values = {
        "agreed_amount": row.agreed_amount,
        "base_ea": row.base_ea,
        "above_ea": row.above_ea,
    }
    for step in row.calculation_steps:
        name = step.get("name")
        rounded_result = step.get("rounded_result")
        if name in amount_values and isinstance(rounded_result, str):
            amount_values[name] = Decimal(rounded_result)

    return CalculationOut(
        id=row.id,
        case_id=row.case_id,
        calculation_version=row.calculation_version,
        case_version=row.case_version,
        inputs=CalculationInputOut(
            approved_hours=row.approved_hours,
            agreed_rate=row.agreed_rate,
            work_start_date=row.work_start_date,
            work_end_date=row.work_end_date,
        ),
        rule=rule,
        amounts=CalculationAmountsOut(
            agreed_amount=amount_values["agreed_amount"],
            base_ea=amount_values["base_ea"],
            above_ea=amount_values["above_ea"],
        ),
        formula=CalculationFormulaOut(
            version=row.formula_version, expression=row.formula_expression
        ),
        rounding=CalculationRoundingOut(mode=row.rounding_mode, scale=row.rounding_scale),
        steps=[CalculationStepOut.model_validate(step) for step in row.calculation_steps],
        validation=CalculationValidationOut(
            status=cast(Literal["valid", "review_required", "invalid"], row.validation_status),
            issues=[CalculationIssueOut.model_validate(issue) for issue in row.validation_issues],
        ),
        calculated_by_user_id=row.calculated_by_user_id,
        calculated_at=row.calculated_at,
    )


def rule_out(rule: CalculationRuleVersion) -> CalculationRuleOut:
    return CalculationRuleOut(
        id=rule.id,
        version=rule.version,
        ea_rate=rule.ea_rate,
        effective_from=rule.effective_from,
        effective_to=rule.effective_to,
        business_validation_status=cast(
            Literal["confirmed", "demonstrator", "pending"],
            rule.business_validation_status,
        ),
        created_at=rule.created_at,
    )


def list_rule_versions(db: Session, principal: Principal) -> list[CalculationRuleOut]:
    require_operations(principal)
    return [rule_out(rule) for rule in queries.list_rules(db)]


def calculate(
    db: Session,
    principal: Principal,
    case_id: int,
    expected_version: int,
    *,
    now: datetime,
) -> CalculationOut:
    try:
        case = _load_locked_case(db, principal, case_id, expected_version, now)
        rule, rule_issues = _select_rule(db, case)
        outcome = calculate_above_ea(
            approved_hours=case.approved_hours,
            agreed_rate=case.agreed_rate,
            ea_rate=rule.ea_rate if rule else None,
            work_start_date=case.work_start_date,
            work_end_date=case.work_end_date,
            rule_issues=rule_issues,
        )
        result = CalculationResult(
            case_id=case.id,
            calculation_version=queries.next_version(db, case.id),
            case_version=case.version,
            approved_hours=case.approved_hours,
            agreed_rate=case.agreed_rate,
            work_start_date=case.work_start_date,
            work_end_date=case.work_end_date,
            rule_version_id=rule.id if rule else None,
            rule_version=rule.version if rule else None,
            ea_rate=rule.ea_rate if rule else None,
            rule_effective_from=rule.effective_from if rule else None,
            rule_effective_to=rule.effective_to if rule else None,
            rule_business_validation_status=(rule.business_validation_status if rule else None),
            agreed_amount=outcome.agreed_amount,
            base_ea=outcome.base_ea,
            above_ea=outcome.above_ea,
            formula_version=FORMULA_VERSION,
            formula_expression=FORMULA_EXPRESSION,
            rounding_mode=ROUNDING_MODE,
            rounding_scale=ROUNDING_SCALE,
            calculation_steps=_steps_json(outcome.steps),
            validation_status=outcome.status.value,
            validation_issues=_issues_json(outcome.issues),
            calculated_by_user_id=principal.user_id,
            calculated_at=now,
        )
        db.add(result)
        db.flush()
        response = result_out(result)
        queue_refresh(db, principal, {case_id}, now)
        commit_with_refresh(db)
        return response
    except Exception:
        db.rollback()
        raise


def list_calculations(db: Session, principal: Principal, case_id: int) -> list[CalculationOut]:
    case = case_queries.get_case(
        db,
        require_operations(principal),
        case_id,
        include_deprecated=case_queries.can_view_deprecated(principal),
    )
    if case is None:
        raise _not_found()
    return [result_out(row) for row in queries.list_results(db, case.id)]
