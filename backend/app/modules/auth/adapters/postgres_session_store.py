from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.modules.auth.models import AuthSession
from app.modules.auth.ports import SessionRecord


def utc(value: datetime) -> datetime:
    # SQLite loses timezone info in unit tests; PostgreSQL preserves TIMESTAMPTZ in runtime.
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


def record(row: AuthSession) -> SessionRecord:
    return SessionRecord(
        row.id,
        row.user_id,
        row.csrf_digest,
        utc(row.created_at),
        utc(row.last_activity_at),
        utc(row.expires_at),
        utc(row.revoked_at) if row.revoked_at else None,
    )


class PostgresSessionStore:
    """Participates in the caller's transaction; never commits independently."""

    def __init__(self, db: Session):
        self.db = db

    def create(
        self,
        user_id: UUID,
        token_digest: str,
        csrf_digest: str,
        now: datetime,
        expires_at: datetime,
    ) -> SessionRecord:
        row = AuthSession(
            user_id=user_id,
            token_digest=token_digest,
            csrf_digest=csrf_digest,
            created_at=now,
            last_activity_at=now,
            expires_at=expires_at,
        )
        self.db.add(row)
        self.db.flush()
        return record(row)

    def find(self, token_digest: str, *, lock: bool = False) -> SessionRecord | None:
        query = select(AuthSession).where(AuthSession.token_digest == token_digest)
        if lock:
            query = query.with_for_update()
        row = self.db.scalar(query.execution_options(populate_existing=True))
        return record(row) if row else None

    def touch(self, session_id: UUID, now: datetime) -> None:
        self.db.execute(
            update(AuthSession).where(AuthSession.id == session_id).values(last_activity_at=now)
        )

    def revoke_one(self, session_id: UUID, now: datetime) -> None:
        self.db.execute(
            update(AuthSession)
            .where(AuthSession.id == session_id, AuthSession.revoked_at.is_(None))
            .values(revoked_at=now)
        )

    def revoke_for_user(self, user_id: UUID, now: datetime) -> None:
        self.db.execute(
            update(AuthSession)
            .where(AuthSession.user_id == user_id, AuthSession.revoked_at.is_(None))
            .values(revoked_at=now)
        )
