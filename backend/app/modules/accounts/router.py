from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.orm import Session

from app.core.dependencies import (
    get_account_admin_principal,
    get_authenticated_session,
    get_db,
)
from app.modules.accounts.locking import lock_account_changes
from app.modules.accounts.schemas import AccountOut, AccountStatusRequest
from app.modules.accounts.service import change_status, list_accounts, read_account
from app.modules.audit.schemas import AuditEventOut
from app.modules.audit.service import list_events
from app.modules.auth.adapters.cookie_credentials import CookieCredentials
from app.security.policies import require_capability
from app.security.principal import Principal

router = APIRouter(prefix="/api/accounts", tags=["Account administration"])


def get_account_change_principal(request: Request, db: Session = Depends(get_db)) -> Principal:
    # The guard must precede the actor/session locks taken by authentication.
    lock_account_changes(db)
    auth = get_authenticated_session(request, db)
    require_capability(auth.principal, "account_admin")
    return auth.principal


@router.get("", response_model=list[AccountOut])
def accounts(
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_account_admin_principal),
    db: Session = Depends(get_db),
) -> list[AccountOut]:
    result = list_accounts(db, principal, limit=limit, offset=offset)
    db.commit()
    return result


@router.get("/{user_id}", response_model=AccountOut)
def account(
    user_id: UUID,
    principal: Principal = Depends(get_account_admin_principal),
    db: Session = Depends(get_db),
) -> AccountOut:
    result = read_account(db, principal, user_id)
    db.commit()
    return result


@router.patch("/{user_id}/status", response_model=AccountOut)
def account_status(
    user_id: UUID,
    payload: AccountStatusRequest,
    request: Request,
    response: Response,
    principal: Principal = Depends(get_account_change_principal),
    db: Session = Depends(get_db),
) -> AccountOut:
    result = change_status(db, principal, request.app.state.clock, user_id, payload)
    db.commit()
    if user_id == principal.user_id and not result.active:
        CookieCredentials(request.app.state.settings).clear(response)
    return result


@router.get("/{user_id}/history", response_model=list[AuditEventOut])
def account_history(
    user_id: UUID,
    limit: int = Query(default=100, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_account_admin_principal),
    db: Session = Depends(get_db),
) -> list[AuditEventOut]:
    read_account(db, principal, user_id)
    result = list_events(
        db, principal, entity_kind="account", entity_id=str(user_id), limit=limit, offset=offset
    )
    db.commit()
    return result
