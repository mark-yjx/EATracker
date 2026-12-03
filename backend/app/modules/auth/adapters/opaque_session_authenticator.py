from datetime import timedelta

from app.core.errors import ApiError
from app.modules.auth.ports import Accounts, AuthenticatedSession, Clock, SessionStore
from app.modules.auth.service import digest
from app.security.principal import Principal


class OpaqueSessionAuthenticator:
    def __init__(self, store: SessionStore, accounts: Accounts, clock: Clock, idle_seconds: int):
        self.store, self.accounts, self.clock, self.idle_seconds = (
            store,
            accounts,
            clock,
            idle_seconds,
        )

    def authenticate(
        self, token: str | None, *, user_activity: bool = False
    ) -> AuthenticatedSession:
        failure = ApiError(401, "UNAUTHENTICATED", "Sign in to continue.")
        if not token or len(token) > 128:
            raise failure
        token_digest = digest(token)
        initial = self.store.find(token_digest)
        if initial is None:
            raise failure
        # All authenticated requests lock current account state before the session. A future
        # mutation uses this same transaction, so an account deactivation cannot be bypassed.
        account = self.accounts.read_access(initial.user_id, lock=True)
        session = self.store.find(token_digest, lock=True)
        now = self.clock()
        if (
            account is None
            or not account.active
            or session is None
            or session.revoked_at is not None
            or now >= session.expires_at
            or now >= session.last_activity_at + timedelta(seconds=self.idle_seconds)
        ):
            raise failure
        if user_activity:
            self.store.touch(session.id, now)
        principal = Principal(account.user_id, account.operations_team_id, account.capabilities)
        return AuthenticatedSession(principal, account, session)
