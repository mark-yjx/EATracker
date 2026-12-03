from datetime import date
from decimal import Decimal

from app.modules.calculations.domain import (
    ValidationIssue,
    ValidationStatus,
    calculate_above_ea,
)


def calculate(**overrides):
    values = {
        "approved_hours": Decimal("20.00"),
        "agreed_rate": Decimal("300.00"),
        "ea_rate": Decimal("200.00"),
        "work_start_date": date(2026, 1, 1),
        "work_end_date": date(2026, 1, 31),
    }
    values.update(overrides)
    return calculate_above_ea(**values)


def test_ac1_decimal_calculation_is_exact():
    result = calculate()
    assert result.status == ValidationStatus.VALID
    assert result.agreed_amount == Decimal("6000.00")
    assert result.base_ea == Decimal("4000.00")
    assert result.above_ea == Decimal("2000.00")
    assert [step.name for step in result.steps] == ["agreed_amount", "base_ea", "above_ea"]


def test_ac1_each_product_is_rounded_half_up_before_subtraction():
    result = calculate(
        approved_hours=Decimal("0.15"),
        agreed_rate=Decimal("0.10"),
        ea_rate=Decimal("0.03"),
    )
    assert result.steps[0].unrounded_result == "0.0150"
    assert result.steps[1].unrounded_result == "0.0045"
    assert result.agreed_amount == Decimal("0.02")
    assert result.base_ea == Decimal("0.00")
    assert result.above_ea == Decimal("0.02")


def test_ac1_documented_fixed_demo_calculation_example():
    result = calculate(
        approved_hours=Decimal("100"),
        agreed_rate=Decimal("50.00"),
        ea_rate=Decimal("45.0000"),
    )
    # Independent fixed values from the team calculation example, not recomputed in the test.
    assert result.agreed_amount == Decimal("5000.00")
    assert result.base_ea == Decimal("4500.00")
    assert result.above_ea == Decimal("500.00")


def test_ac1_documented_half_up_boundary_example():
    result = calculate(
        approved_hours=Decimal("0.5"),
        agreed_rate=Decimal("1.01"),
        ea_rate=Decimal("1.0000"),
    )
    assert result.steps[0].unrounded_result == "0.505"
    assert result.steps[1].unrounded_result == "0.50000"
    assert result.agreed_amount == Decimal("0.51")
    assert result.base_ea == Decimal("0.50")
    assert result.above_ea == Decimal("0.01")


def test_ac3_missing_and_invalid_inputs_return_structured_issues():
    result = calculate(
        approved_hours=Decimal("0"), agreed_rate=None, ea_rate=None, work_end_date=None
    )
    assert result.status == ValidationStatus.INVALID
    assert (result.agreed_amount, result.base_ea, result.above_ea) == (None, None, None)
    assert {issue.code for issue in result.issues} == {
        "INVALID_HOURS",
        "MISSING_AGREED_RATE",
        "MISSING_WORK_DATES",
        "MISSING_EA_RATE",
    }
    assert result.steps == ()


def test_ac3_zero_or_negative_above_ea_requires_review():
    zero = calculate(agreed_rate=Decimal("200"))
    negative = calculate(agreed_rate=Decimal("199.99"))
    for result in (zero, negative):
        assert result.status == ValidationStatus.REVIEW_REQUIRED
        assert {issue.code for issue in result.issues} == {"NON_POSITIVE_ABOVE_EA"}
    assert zero.above_ea == Decimal("0.00")
    assert negative.above_ea == Decimal("-0.20")


def test_ac3_negative_hours_are_invalid_defensively():
    result = calculate(approved_hours=Decimal("-1"))
    assert result.status == ValidationStatus.INVALID
    assert [issue.code for issue in result.issues] == ["INVALID_HOURS"]


def test_ac3_rule_review_issue_is_preserved():
    issue = ValidationIssue(
        "CROSS_RULE_PERIOD",
        "The work period crosses EA rule boundaries and requires review.",
        "work_start_date",
        ValidationStatus.REVIEW_REQUIRED,
    )
    result = calculate(ea_rate=None, rule_issues=(issue,))
    assert result.status == ValidationStatus.REVIEW_REQUIRED
    assert [item.code for item in result.issues] == ["CROSS_RULE_PERIOD"]
