from datetime import datetime

from app.modules.calculations.schemas import iso_utc


def test_iso_utc_with_naive_datetime():
    naive_dt = datetime(2026, 1, 1, 12, 0, 0)
    result = iso_utc(naive_dt)
    assert result == "2026-01-01T12:00:00Z"
