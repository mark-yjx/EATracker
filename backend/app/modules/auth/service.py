import hashlib
import secrets
from dataclasses import dataclass
from datetime import timedelta
from uuid import UUID

from app.core.errors import ApiError
from app.modules.accounts.contracts import AccountAccess
from app.modules.auth.ports import Accounts, Clock, IdentityVerifier, SessionRecord, SessionStore


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


@dataclass(frozen=True, slots=True, repr=False)
class LoginResult:
    account: AccountAccess
    token: str
    csrf: str
    session: SessionRecord


class SessionService:
    def __init__(
        self,
        store: SessionStore,
        accounts: Accounts,
        verifier: IdentityVerifier,
        clock: Clock,
        absolute_seconds: int,
    ):
        self.store, self.accounts, self.verifier = store, accounts, verifier
        self.clock, self.absolute_seconds = clock, absolute_seconds

    def login(self, username: str, password: str) -> LoginResult:
        user_id = self.verifier.verify(username, password)
        account = self.accounts.read_access(user_id, lock=True) if user_id else None
        if account is None or not account.active:
            raise ApiError(401, "INVALID_CREDENTIALS", "Unable to sign in with those credentials.")
        now = self.clock()
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        session = self.store.create(
            account.user_id,
            digest(token),
            digest(csrf),
            now,
            now + timedelta(seconds=self.absolute_seconds),
        )
        return LoginResult(account, token, csrf, session)

    def logout(self, session_id: UUID) -> None:
        self.store.revoke_one(session_id, self.clock())

    def revoke_all(self, user_id: UUID) -> None:
        """Caller must lock the account and commit account/status/audit changes atomically."""
        self.store.revoke_for_user(user_id, self.clock())
