from datetime import UTC, datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, field_validator


class AuditEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    entity_kind: str
    entity_id: str
    event_type: str
    actor_user_id: UUID
    operations_team_id: UUID | None
    occurred_at: datetime
    before_values: dict
    after_values: dict
    reason: str | None

    @field_validator("occurred_at")
    @classmethod
    def utc_time(cls, value: datetime) -> datetime:
        # SQLite loses timezone metadata; the service only stores UTC timestamps.
        return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
