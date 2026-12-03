from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import ApiError
from app.modules.accounts.locking import require_account_change_lock
from app.modules.accounts.models import User, UserCapability
from app.modules.accounts.schemas import AccountOut, AccountStatusRequest, CaseOwnerOut
from app.modules.audit.service import append_event
from app.modules.auth.adapters.postgres_session_store import PostgresSessionStore
from app.modules.auth.ports import Clock
from app.security.policies import require_capability, require_case_team
from app.security.principal import Principal


def _account_out(db: Session, user: User) -> AccountOut:
    capabilities = db.scalars(
        select(UserCapability.capability)
        .where(UserCapability.user_id == user.id)
        .order_by(UserCapability.capability)
    )
    return AccountOut(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        active=user.active,
        version=user.version,
        operations_team_id=user.operations_team_id,
        capabilities=list(capabilities),
    )


def read_account(db: Session, principal: Principal, user_id: UUID) -> AccountOut:
    require_capability(principal, "account_admin")
    user = db.get(User, user_id, populate_existing=True)
    if user is None:
        raise ApiError(404, "NOT_FOUND", "The requested account was not found.")
    return _account_out(db, user)


def list_accounts(
    db: Session, principal: Principal, *, limit: int = 100, offset: int = 0
) -> list[AccountOut]:
    require_capability(principal, "account_admin")
    if not 1 <= limit <= 200 or offset < 0:
        raise ValueError("Invalid account pagination.")
    users = db.scalars(select(User).order_by(User.username, User.id).limit(limit).offset(offset))
    return [_account_out(db, user) for user in users]


def change_status(
    db: Session,
    principal: Principal,
    clock: Clock,
    user_id: UUID,
    payload: AccountStatusRequest,
) -> AccountOut:
    """Status, version, all session revocations and audit share the route transaction."""
    require_capability(principal, "account_admin")
    require_account_change_lock(db)
    user = db.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None:
        raise ApiError(404, "NOT_FOUND", "The requested account was not found.")
    if user.version != payload.expected_version:
        raise ApiError(409, "VERSION_CONFLICT", "The account changed. Refresh before trying again.")
    if user.active == payload.active:
        raise ApiError(409, "ACCOUNT_STATE_UNCHANGED", "The account already has this status.")
    is_admin = db.scalar(
        select(UserCapability.user_id).where(
            UserCapability.user_id == user.id, UserCapability.capability == "account_admin"
        )
    )
    if not payload.active and is_admin:
        active_admins = db.scalar(
            select(func.count())
            .select_from(User)
            .join(UserCapability)
            .where(User.active.is_(True), UserCapability.capability == "account_admin")
        )
        if active_admins is None or active_admins <= 1:
            raise ApiError(
                409, "LAST_ACTIVE_ADMIN", "At least one configured administrator must stay active."
            )
    before = {"active": user.active, "version": user.version}
    user.active = payload.active
    user.version += 1
    # Re-enable also revokes any residual sessions; it can never revive an old cookie.
    now = clock()
    PostgresSessionStore(db).revoke_for_user(user.id, now)
    append_event(
        db,
        principal,
        lambda: now,
        entity_kind="account",
        entity_id=str(user.id),
        event_type="account.reenabled" if user.active else "account.disabled",
        before_values=before,
        after_values={"active": user.active, "version": user.version},
        reason=payload.reason,
    )
    return _account_out(db, user)


def read_case_owner(
    db: Session, principal: Principal, *, case_team_id: UUID, owner_user_id: UUID
) -> CaseOwnerOut:
    """Only call with team/owner IDs loaded from an already authorised Case record.

    This helper exposes no account-management data to Operations. It retains the
    current owner reference after deactivation; transferring a Case is S07 work.
    """
    require_case_team(principal, case_team_id)
    user = db.get(User, owner_user_id, populate_existing=True)
    if user is None:
        raise ApiError(404, "NOT_FOUND", "The recorded case owner was not found.")
    return CaseOwnerOut(id=user.id, display_name=user.display_name, active=user.active)
