from collections.abc import Iterator
from dataclasses import replace

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.modules.accounts.access import AccountReader
from app.modules.auth.adapters.cookie_credentials import CookieCredentials
from app.modules.auth.adapters.local_identity_verifier import LocalIdentityVerifier
from app.modules.auth.adapters.opaque_session_authenticator import OpaqueSessionAuthenticator
from app.modules.auth.adapters.postgres_session_store import PostgresSessionStore
from app.modules.auth.ports import AuthenticatedSession
from app.modules.auth.service import SessionService
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_db(request: Request) -> Iterator[Session]:
    with request.app.state.session_factory() as db:
        try:
            yield db
        finally:
            # Route/service owns commit before success. Cleanup cannot accidentally commit.
            db.rollback()


def get_session_service(request: Request, db: Session = Depends(get_db)) -> SessionService:
    settings = get_settings(request)
    return SessionService(
        PostgresSessionStore(db),
        AccountReader(db),
        LocalIdentityVerifier(AccountReader(db)),
        request.app.state.clock,
        settings.session_absolute_seconds,
    )


def get_authenticated_session(
    request: Request, db: Session = Depends(get_db)
) -> AuthenticatedSession:
    settings = get_settings(request)
    cookies = CookieCredentials(settings)
    authenticator = OpaqueSessionAuthenticator(
        PostgresSessionStore(db),
        AccountReader(db),
        request.app.state.clock,
        settings.session_idle_seconds,
    )
    authenticated = authenticator.authenticate(cookies.extract(request))
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        cookies.require_csrf(request, authenticated.session)
    # Reads/polling do not refresh idle expiry unless explicitly marked as user interaction.
    if (
        request.method not in {"GET", "HEAD", "OPTIONS"}
        or request.headers.get("x-user-activity") == "1"
    ):
        now = request.app.state.clock()
        PostgresSessionStore(db).touch(authenticated.session.id, now)
        return replace(authenticated, session=replace(authenticated.session, last_activity_at=now))
    return authenticated


def get_current_principal(
    auth: AuthenticatedSession = Depends(get_authenticated_session),
) -> Principal:
    return auth.principal


def get_operations_principal(principal: Principal = Depends(get_current_principal)) -> Principal:
    require_operations(principal)
    return principal


def get_account_admin_principal(principal: Principal = Depends(get_current_principal)) -> Principal:
    require_capability(principal, "account_admin")
    return principal
