"""Pure, deterministic Above EA calculation rules.

This module deliberately has no FastAPI, SQLAlchemy or authentication imports.
All numeric inputs and outputs are Decimal values; floats never enter the
calculation boundary.
"""

from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from enum import StrEnum

CENT = Decimal("0.01")
FORMULA_VERSION = "above-ea-v1"
FORMULA_EXPRESSION = (
    "agreed_amount=round(approved_hours*agreed_rate); "
    "base_ea=round(approved_hours*ea_rate); above_ea=agreed_amount-base_ea"
)
ROUNDING_MODE = "ROUND_HALF_UP"
ROUNDING_SCALE = 2


class ValidationStatus(StrEnum):
    VALID = "valid"
    REVIEW_REQUIRED = "review_required"
    INVALID = "invalid"


@dataclass(frozen=True, slots=True)
class ValidationIssue:
    code: str
    message: str
    field: str | None = None
    severity: ValidationStatus = ValidationStatus.INVALID


@dataclass(frozen=True, slots=True)
class CalculationStep:
    name: str
    expression: str
    operands: dict[str, str]
    unrounded_result: str
    rounded_result: str


@dataclass(frozen=True, slots=True)
class CalculationOutcome:
    agreed_amount: Decimal | None
    base_ea: Decimal | None
    above_ea: Decimal | None
    status: ValidationStatus
    issues: tuple[ValidationIssue, ...]
    steps: tuple[CalculationStep, ...]


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def _decimal_text(value: Decimal) -> str:
    return format(value, "f")


def calculate_above_ea(
    *,
    approved_hours: Decimal | None,
    agreed_rate: Decimal | None,
    ea_rate: Decimal | None,
    work_start_date: date | None,
    work_end_date: date | None,
    rule_issues: tuple[ValidationIssue, ...] = (),
) -> CalculationOutcome:
    """Calculate a snapshot and return issues instead of raising for business data."""
    issues = list(rule_issues)
    if approved_hours is None:
        issues.append(
            ValidationIssue("MISSING_HOURS", "Approved hours are required.", "approved_hours")
        )
    elif approved_hours <= 0:
        issues.append(
            ValidationIssue(
                "INVALID_HOURS", "Approved hours must be greater than zero.", "approved_hours"
            )
        )
    if agreed_rate is None:
        issues.append(
            ValidationIssue("MISSING_AGREED_RATE", "Agreed rate is required.", "agreed_rate")
        )
    elif agreed_rate < 0:
        issues.append(
            ValidationIssue("INVALID_AGREED_RATE", "Agreed rate cannot be negative.", "agreed_rate")
        )
    if work_start_date is None or work_end_date is None:
        issues.append(
            ValidationIssue(
                "MISSING_WORK_DATES",
                "Both work start and end dates are required to select an EA rule.",
                "work_start_date" if work_start_date is None else "work_end_date",
            )
        )
    elif work_end_date < work_start_date:
        issues.append(
            ValidationIssue(
                "INVALID_WORK_DATES",
                "Work end date cannot be before the start date.",
                "work_end_date",
            )
        )
    if ea_rate is None and not rule_issues:
        issues.append(
            ValidationIssue("MISSING_EA_RATE", "An applicable EA rate is required.", "ea_rate")
        )
    elif ea_rate is not None and ea_rate <= 0:
        issues.append(
            ValidationIssue("INVALID_EA_RATE", "The selected EA rate must be positive.", "ea_rate")
        )

    invalid = any(issue.severity == ValidationStatus.INVALID for issue in issues)
    if invalid or approved_hours is None or agreed_rate is None or ea_rate is None:
        return CalculationOutcome(
            agreed_amount=None,
            base_ea=None,
            above_ea=None,
            status=ValidationStatus.INVALID if invalid else ValidationStatus.REVIEW_REQUIRED,
            issues=tuple(issues),
            steps=(),
        )

    agreed_unrounded = approved_hours * agreed_rate
    base_unrounded = approved_hours * ea_rate
    agreed_amount = _money(agreed_unrounded)
    base_ea = _money(base_unrounded)
    above_ea = agreed_amount - base_ea
    steps = (
        CalculationStep(
            name="agreed_amount",
            expression="approved_hours × agreed_rate",
            operands={
                "approved_hours": _decimal_text(approved_hours),
                "agreed_rate": _decimal_text(agreed_rate),
            },
            unrounded_result=_decimal_text(agreed_unrounded),
            rounded_result=f"{agreed_amount:.2f}",
        ),
        CalculationStep(
            name="base_ea",
            expression="approved_hours × ea_rate",
            operands={
                "approved_hours": _decimal_text(approved_hours),
                "ea_rate": _decimal_text(ea_rate),
            },
            unrounded_result=_decimal_text(base_unrounded),
            rounded_result=f"{base_ea:.2f}",
        ),
        CalculationStep(
            name="above_ea",
            expression="agreed_amount − base_ea",
            operands={
                "agreed_amount": f"{agreed_amount:.2f}",
                "base_ea": f"{base_ea:.2f}",
            },
            unrounded_result=f"{above_ea:.2f}",
            rounded_result=f"{above_ea:.2f}",
        ),
    )
    if above_ea <= 0:
        issues.append(
            ValidationIssue(
                "NON_POSITIVE_ABOVE_EA",
                "Above EA is zero or negative and requires review.",
                "above_ea",
                ValidationStatus.REVIEW_REQUIRED,
            )
        )
    status = (
        ValidationStatus.REVIEW_REQUIRED
        if any(issue.severity == ValidationStatus.REVIEW_REQUIRED for issue in issues)
        else ValidationStatus.VALID
    )
    return CalculationOutcome(agreed_amount, base_ea, above_ea, status, tuple(issues), steps)
