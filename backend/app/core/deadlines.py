"""Minute-precise commitments; old calendar dates mean 23:59 in Sydney.

API timestamps need an explicit UTC offset. Database values are UTC; SQLite
strips tzinfo on reads, so only database/read helpers may restore UTC to them.
"""

import re
from datetime import UTC, date, datetime, time
from typing import Any
from zoneinfo import ZoneInfo

SYDNEY = ZoneInfo("Australia/Sydney")


def legacy_deadline(value: date) -> datetime:
    return datetime.combine(value, time(23, 59), SYDNEY).astimezone(UTC)


def parse_deadline(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, str):
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            return legacy_deadline(date.fromisoformat(value))
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError as exc:
            raise ValueError("Use an ISO date and time with an explicit UTC offset.") from exc
    elif isinstance(value, date) and not isinstance(value, datetime):
        return legacy_deadline(value)
    if not isinstance(value, datetime) or value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("Deadline must include a timezone offset, for example +11:00.")
    if value.second or value.microsecond:
        raise ValueError("Enter a deadline to the minute, without seconds.")
    return value.astimezone(UTC)


def as_utc(value: datetime | date) -> datetime:
    """Normalize stored values (including SQLite's naive UTC) for comparisons."""
    if not isinstance(value, datetime):
        return legacy_deadline(value)
    return (value if value.tzinfo else value.replace(tzinfo=UTC)).astimezone(UTC)


def utc_string(value: datetime | date | None) -> str | None:
    return as_utc(value).isoformat().replace("+00:00", "Z") if value is not None else None


def deadline_state(deadline: datetime | date | None, now: datetime) -> str:
    if deadline is None:
        return "no_deadline"
    instant, current = as_utc(deadline), as_utc(now)
    if current >= instant:
        return "overdue"
    return (
        "due_today"
        if instant.astimezone(SYDNEY).date() == current.astimezone(SYDNEY).date()
        else "due"
    )


def deadline_label(value: datetime) -> str:
    local = as_utc(value).astimezone(SYDNEY)
    offset = local.strftime("%z")
    return f"{local:%d %b %Y, %H:%M %Z} (UTC{offset[:3]}:{offset[3:]})"
