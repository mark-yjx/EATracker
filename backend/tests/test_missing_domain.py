from datetime import date
from decimal import Decimal

from app.modules.calculations.domain import calculate_above_ea


def test_calculate_above_ea_invalid_inputs():
    outcome_negative_rate = calculate_above_ea(
        approved_hours=Decimal("100"),
        agreed_rate=Decimal("-10"),
        ea_rate=Decimal("50"),
        work_start_date=date(2026, 1, 1),
        work_end_date=date(2026, 1, 31),
    )
    assert any(issue.code == "INVALID_AGREED_RATE" for issue in outcome_negative_rate.issues)

    outcome_bad_dates = calculate_above_ea(
        approved_hours=Decimal("100"),
        agreed_rate=Decimal("12.5"),
        ea_rate=Decimal("50"),
        work_start_date=date(2026, 1, 31),
        work_end_date=date(2026, 1, 1),
    )
    assert any(issue.code == "INVALID_WORK_DATES" for issue in outcome_bad_dates.issues)

    outcome_zero_ea_rate = calculate_above_ea(
        approved_hours=Decimal("100"),
        agreed_rate=Decimal("12.5"),
        ea_rate=Decimal("0"),
        work_start_date=date(2026, 1, 1),
        work_end_date=date(2026, 1, 31),
    )
    assert any(issue.code == "INVALID_EA_RATE" for issue in outcome_zero_ea_rate.issues)
