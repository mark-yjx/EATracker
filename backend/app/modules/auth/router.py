from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.orm import Session

from app.core.dependencies import get_authenticated_session, get_db, get_session_service
from app.modules.auth.adapters.cookie_credentials import CookieCredentials
from app.modules.auth.ports import AuthenticatedSession
from app.modules.auth.schemas import Identity, LoginRequest, SessionTiming
from app.modules.auth.service import SessionService

router = APIRouter(tags=["Authentication"])


@router.post("/api/auth/login", response_model=Identity)
def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    service: SessionService = Depends(get_session_service),
    db: Session = Depends(get_db),
) -> Identity:
    cookies = CookieCredentials(request.app.state.settings)
    cookies.require_origin(request)
    result = service.login(payload.username, payload.password.get_secret_value())
    db.commit()
    cookies.set(response, result)
    timing = SessionTiming.current(
        result.session, request.app.state.clock(), request.app.state.settings.session_idle_seconds
    )
    return Identity.from_account(result.account, timing)


@router.get("/api/me", response_model=Identity)
def me(
    request: Request,
    auth: AuthenticatedSession = Depends(get_authenticated_session),
    db: Session = Depends(get_db),
) -> Identity:
    timing = SessionTiming.current(
        auth.session, request.app.state.clock(), request.app.state.settings.session_idle_seconds
    )
    identity = Identity.from_account(auth.account, timing)
    db.commit()
    return identity


@router.post("/api/auth/logout", status_code=204)
def logout(
    request: Request,
    auth: AuthenticatedSession = Depends(get_authenticated_session),
    service: SessionService = Depends(get_session_service),
    db: Session = Depends(get_db),
) -> Response:
    service.logout(auth.session.id)
    db.commit()
    response = Response(status_code=204)
    CookieCredentials(request.app.state.settings).clear(response)
    return response
