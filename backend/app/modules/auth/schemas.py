from datetime import datetime, timedelta
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, SecretStr

from app.modules.accounts.contracts import AccountAccess
from app.modules.auth.ports import SessionRecord


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=1, max_length=120, pattern=r"^[a-zA-Z0-9._-]+$")
    password: SecretStr = Field(min_length=1, max_length=1024)


class UserIdentity(BaseModel):
    id: UUID
    username: str
    display_name: str
    active: bool


class SessionTiming(BaseModel):
    warning_seconds: int
    idle_remaining_seconds: int
    absolute_remaining_seconds: int

    @classmethod
    def current(cls, record: SessionRecord, now: datetime, idle_seconds: int) -> "SessionTiming":
        idle_end = record.last_activity_at + timedelta(seconds=idle_seconds)
        return cls(
            warning_seconds=min(60, idle_seconds // 2),
            idle_remaining_seconds=max(0, int((idle_end - now).total_seconds())),
            absolute_remaining_seconds=max(0, int((record.expires_at - now).total_seconds())),
        )


class Identity(BaseModel):
    user: UserIdentity
    operations_team_id: UUID | None
    capabilities: list[str]
    session_timing: SessionTiming

    @classmethod
    def from_account(cls, account: AccountAccess, timing: SessionTiming) -> "Identity":
        return cls(
            user=UserIdentity(
                id=account.user_id,
                username=account.username,
                display_name=account.display_name,
                active=account.active,
            ),
            operations_team_id=account.operations_team_id,
            session_timing=timing,
            capabilities=sorted(account.capabilities),
        )
