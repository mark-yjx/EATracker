"""Resolve effective rows in the existing policy histories, without a second rule store."""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError


def aware(value: datetime) -> datetime:
    # The application writes UTC; SQLite drops the timezone on read.
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


_READ_CACHE = "effective_policy_rows"


def effective_row(db: Session, model, now: datetime):
    cache = db.info.get(_READ_CACHE)
    key = (model, now)
    if cache is not None and key in cache:
        return cache[key]
    row = db.scalar(
        select(model)
        .where(func.coalesce(model.effective_at, model.created_at) <= now)
        .order_by(model.version.desc())
        .limit(1)
    )
    if cache is not None:
        cache[key] = row
    return row


@contextmanager
def cached_policy_reads(db: Session) -> Iterator[None]:
    """Reuse each effective policy row for one read-only request at one instant.

    Only for reads: a write in the same session could otherwise see an old row.
    """
    owner = _READ_CACHE not in db.info
    if owner:
        db.info[_READ_CACHE] = {}
    try:
        yield
    finally:
        if owner:
            db.info.pop(_READ_CACHE, None)


def require_no_pending_revision(row, now: datetime) -> None:
    if row is not None and row.effective_at is not None and aware(row.effective_at) > now:
        raise ApiError(
            409,
            "POLICY_ALREADY_SCHEDULED",
            "A revision is scheduled. Wait for it to take effect before publishing another.",
        )
