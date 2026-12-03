from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol
from uuid import UUID

from app.modules.accounts.contracts import AccountAccess
from app.security.principal import Principal

type Clock = Callable[[], datetime]


@dataclass(frozen=True, slots=True)
class SessionRecord:
    id: UUID
    user_id: UUID
    csrf_digest: str
    created_at: datetime
    last_activity_at: datetime
    expires_at: datetime
    revoked_at: datetime | None


@dataclass(frozen=True, slots=True)
class AuthenticatedSession:
    principal: Principal
    account: AccountAccess
    session: SessionRecord


class SessionStore(Protocol):
    def create(
        self,
        user_id: UUID,
        token_digest: str,
        csrf_digest: str,
        now: datetime,
        expires_at: datetime,
    ) -> SessionRecord: ...
    def find(self, token_digest: str, *, lock: bool = False) -> SessionRecord | None: ...
    def touch(self, session_id: UUID, now: datetime) -> None: ...
    def revoke_one(self, session_id: UUID, now: datetime) -> None: ...
    def revoke_for_user(self, user_id: UUID, now: datetime) -> None: ...


class Accounts(Protocol):
    def read_access(self, user_id: UUID, *, lock: bool = False) -> AccountAccess | None: ...


class IdentityVerifier(Protocol):
    def verify(self, username: str, password: str) -> UUID | None: ...


class Authenticator(Protocol):
    def authenticate(
        self, token: str | None, *, user_activity: bool = False
    ) -> AuthenticatedSession: ...
