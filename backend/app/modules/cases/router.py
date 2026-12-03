"""HTTP routes for payment cases. Business rules live in service.py.

Every route uses the shared authentication dependency and the shared database
Session, so the case work runs in the transaction that authentication opened.
Write routes do not commit: the service commits once, after it has built the
response. Read routes commit once, after the response is ready.
"""

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.dependencies import (
    get_authenticated_session,
    get_current_principal,
    get_db,
    get_operations_principal,
    get_settings,
)
from app.core.errors import ApiError
from app.modules.accounts.access import AccountReader
from app.modules.accounts.locking import lock_account_changes
from app.modules.cases import late_payment, service
from app.modules.cases.schemas import (
    ActionComplete,
    ActionCreate,
    ActionOut,
    ActionUpdate,
    BlockerCreate,
    BlockerOut,
    BlockerReview,
    BlockerUpdate,
    BlockerWithdraw,
    CaseArchive,
    CaseCreate,
    CaseDeprecationReceipt,
    CaseListOut,
    CaseOut,
    CaseOwnerOut,
    CaseRestore,
    CaseSummaryOut,
    CaseTransfer,
    CaseUpdate,
    CompletedCaseListOut,
    HistoryEventOut,
    LatePaymentPolicyIn,
    LatePaymentPolicyOut,
)
from app.modules.cases.workflow import Stage
from app.security.policies import require_capability, require_operations
from app.security.principal import Principal

router = APIRouter(prefix="/api/cases", tags=["Cases"])


def get_now(request: Request) -> datetime:
    """The application clock, so tests can control time."""
    return request.app.state.clock()


@router.post("", response_model=CaseOut, status_code=201)
def create_case(
    data: CaseCreate,
    response: Response,
    idempotency_key: str | None = Header(default=None),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
    now: datetime = Depends(get_now),
) -> CaseOut:
    """Create a payment case.

    Send a fresh `Idempotency-Key` header (for example a UUID) for each new form.
    Resending the same key with the same data returns the original case (200).
    """
    key = (idempotency_key or "").strip()
    if not 8 <= len(key) <= 100:
        raise ApiError(
            422,
            "VALIDATION_ERROR",
            "Check the request fields.",
            fields={"header.idempotency-key": "Send a key of 8 to 100 characters."},
        )
    result, created = service.create_case(
        db, principal, data, key, now=now, payment_id_prefix=settings.payment_id_prefix
    )
    if not created:
        response.status_code = 200
    return result


@router.get("", response_model=CaseListOut)
def list_cases(
    q: str | None = Query(
        default=None, max_length=100, description="Payment ID, reference or subject"
    ),
    stage: Stage | None = None,
    owner_user_id: UUID | None = None,
    blocked: bool | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CaseListOut:
    items, total = service.list_cases(
        db,
        principal,
        now=now,
        q=q,
        stage=stage.value if stage else None,
        owner_user_id=owner_user_id,
        blocked=blocked,
        limit=limit,
        offset=offset,
    )
    db.commit()
    return CaseListOut(items=items, total=total, limit=limit, offset=offset)


@router.get("/archived", response_model=CaseListOut)
@router.get("/deprecated", response_model=CaseListOut, deprecated=True)
def list_archived(
    q: str | None = Query(
        default=None, max_length=100, description="Payment ID, reference or subject"
    ),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CaseListOut:
    """Archived Cases of the caller's team, newest first. Supervisors only.

    /deprecated is the legacy alias.
    """
    items, total = service.list_deprecated(db, principal, now=now, q=q, limit=limit, offset=offset)
    db.commit()
    return CaseListOut(items=items, total=total, limit=limit, offset=offset)


@router.get("/completed", response_model=CompletedCaseListOut)
def list_completed(
    paid_from: date | None = Query(default=None, description="First Sydney date, inclusive"),
    paid_to: date | None = Query(default=None, description="Last Sydney date, inclusive"),
    q: str | None = Query(
        default=None, max_length=100, description="Payment ID, reference or subject"
    ),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CompletedCaseListOut:
    """Paid and Reconciled Cases by the date they last moved into Paid. Supervisors only."""
    items, total = service.list_completed(
        db,
        principal,
        now=now,
        paid_from=paid_from,
        paid_to=paid_to,
        q=q,
        limit=limit,
        offset=offset,
    )
    db.commit()
    return CompletedCaseListOut(
        items=items,
        total=total,
        limit=limit,
        offset=offset,
        paid_from=paid_from,
        paid_to=paid_to,
    )


@router.get("/summary", response_model=CaseSummaryOut)
def summarize_cases(
    q: str | None = Query(
        default=None, max_length=100, description="Payment ID, reference or subject"
    ),
    stage: Stage | None = None,
    owner_user_id: UUID | None = None,
    blocked: bool | None = None,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> CaseSummaryOut:
    total, stage_counts, blocked_count = service.summarize_cases(
        db,
        principal,
        q=q,
        stage=stage.value if stage else None,
        owner_user_id=owner_user_id,
        blocked=blocked,
    )
    db.commit()
    return CaseSummaryOut(total=total, stage_counts=stage_counts, blocked_count=blocked_count)


@router.get("/attention")
def attention_cases(
    q: str | None = Query(default=None, max_length=100),
    stage: Stage | None = None,
    owner_user_id: UUID | None = None,
    blocked: bool | None = None,
    kind: str | None = Query(
        default=None,
        pattern="^(blocked|missing_information|action_due|payroll_risk|payment_review|payment_verification|finance_follow_up|inactive_owner|late_payment|reapproval_required|confirmed_delay)$",
    ),
    limit: int = Query(10, ge=1, le=100),
    offset: int = Query(0, ge=0),
    include: str = Query(default="attention", pattern="^(attention|all)$"),
    sort: str | None = Query(
        default=None, pattern="^(attention|deadline|updated|stage|stage_age)$"
    ),
    cycle_id: UUID | None = None,
    active_only: bool = False,
    action_status: str | None = Query(default=None, pattern="^(overdue|due_today)$"),
    age_bucket: str | None = Query(default=None, pattern="^(0-7|8-30|31\\+)$"),
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    """Cases needing attention, or every matching Case (include=all) for the workspace list.

    sort: attention (overdue, today, next 3 Sydney days, then reason), deadline, updated,
    stage, stage_age (longest recorded time in the current stage first).
    """
    from app.modules.cases.attention import read_attention

    result = read_attention(
        db,
        principal,
        now,
        q=q,
        stage=stage.value if stage else None,
        owner_user_id=owner_user_id,
        blocked=blocked,
        kind=kind,
        limit=limit,
        offset=offset,
        include=include,
        sort=sort,
        cycle_id=cycle_id,
        active_only=active_only,
        action_status=action_status,
        age_bucket=age_bucket,
    )
    db.commit()
    return result


@router.get("/insights")
def team_insights(
    cycle_id: UUID | None = None,
    days: int = Query(default=30, ge=1, le=90),
    scope: Literal["me", "team"] | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
):
    """Personal work for Operations; team analytics require Supervisor capability."""
    from app.modules.cases.insights import read_insights

    result = read_insights(
        db,
        principal,
        now,
        cycle_id=cycle_id,
        days=days,
        scope=scope,
        start_date=start_date,
        end_date=end_date,
    )
    db.commit()
    return result


@router.get("/owners", response_model=list[CaseOwnerOut])
def list_owners(
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> list[CaseOwnerOut]:
    result = service.list_owners(db, principal)
    db.commit()
    return result


@router.get("/transfer-recipients", response_model=list[CaseOwnerOut])
def transfer_recipients(
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> list[CaseOwnerOut]:
    require_capability(principal, "case_supervisor")
    team_id = require_operations(principal)
    result = [
        CaseOwnerOut(user_id=uid, display_name=name, active=True)
        for uid, name in AccountReader(db).operations_colleagues(team_id)
    ]
    db.commit()
    return result


@router.get("/{case_id}", response_model=CaseOut)
def get_case(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CaseOut:
    result = service.case_out(db, service.get_case(db, principal, case_id, read_only=True), now=now)
    db.commit()
    return result


@router.patch("/{case_id}", response_model=CaseOut)
def update_case(
    case_id: int,
    data: CaseUpdate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CaseOut:
    """Versioned update: edit fields, move the stage and/or record an external outcome."""
    return service.update_case(db, principal, case_id, data, now=now)


def get_transfer_principal(request: Request, db: Session = Depends(get_db)) -> Principal:
    # Transfers lock two accounts. Join account administration's existing guard
    # BEFORE authentication takes the actor/session locks, so reciprocal transfers
    # and concurrent deactivations cannot acquire those account locks in reverse.
    lock_account_changes(db)
    principal = get_authenticated_session(request, db).principal
    require_operations(principal)
    require_capability(principal, "case_supervisor")
    return principal


@router.post("/{case_id}/transfer", response_model=CaseOut)
def transfer_case(
    case_id: int,
    data: CaseTransfer,
    principal: Principal = Depends(get_transfer_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CaseOut:
    """Hand the case over to an active Operations colleague in the same team.

    Needs the case_supervisor capability as well as Operations access, the case
    version last seen and a reason. Stage and blockers do not change.
    """
    return service.transfer_case(db, principal, case_id, data, now=now)


@router.post("/{case_id}/archive", response_model=CaseDeprecationReceipt)
def archive_case(
    case_id: int,
    data: CaseArchive,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CaseDeprecationReceipt:
    """Archive the Case: it leaves work lists but nothing is deleted or released.

    Any Operations user of the team may archive, at any stage, with a reason.
    Returns only a receipt; Supervisors read the retained contents.
    """
    return service.archive_case(db, principal, case_id, data, now=now)


@router.post(
    "/{case_id}/deprecate",
    response_model=CaseDeprecationReceipt,
    deprecated=True,
    summary="Legacy alias of /archive",
)
def deprecate_case(
    case_id: int,
    data: CaseArchive,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CaseDeprecationReceipt:
    """Legacy alias of POST /api/cases/{case_id}/archive, with identical behaviour."""
    return service.archive_case(db, principal, case_id, data, now=now)


@router.post("/{case_id}/restore", response_model=CaseOut)
def restore_case(
    case_id: int,
    data: CaseRestore,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> CaseOut:
    """Restore an Archived Case. Same-team Supervisors only.

    Deadlines, tasks and the recorded owner are unchanged; restore approves nothing.
    """
    return service.restore_case(db, principal, case_id, data, now=now)


@router.get("/{case_id}/history", response_model=list[HistoryEventOut])
def case_history(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> list[HistoryEventOut]:
    result = service.get_history(db, principal, case_id)
    db.commit()
    return result


@router.get("/{case_id}/blockers", response_model=list[BlockerOut])
def list_blockers(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
) -> list[BlockerOut]:
    """Retain closed resolutions and review history in the same team-visible case."""
    case = service.get_case(db, principal, case_id, read_only=True)
    result = [service.blocker_out(blocker, case, db=db) for blocker in case.blockers]
    db.commit()
    return result


@router.post("/{case_id}/blockers", response_model=BlockerOut, status_code=201)
def add_blocker(
    case_id: int,
    data: BlockerCreate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> BlockerOut:
    return service.add_blocker(db, principal, case_id, data, now=now)


@router.patch("/{case_id}/blockers/{blocker_id}", response_model=BlockerOut)
def update_blocker(
    case_id: int,
    blocker_id: int,
    data: BlockerUpdate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> BlockerOut:
    """Edit a blocker's description, or resolve it with `{"resolved": true}`."""
    return service.update_blocker(db, principal, case_id, blocker_id, data, now=now)


@router.post("/{case_id}/blockers/{blocker_id}/review", response_model=BlockerOut)
def review_blocker(
    case_id: int,
    blocker_id: int,
    data: BlockerReview,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> BlockerOut:
    return service.review_blocker(db, principal, case_id, blocker_id, data, now=now)


@router.post("/{case_id}/blockers/{blocker_id}/withdraw", response_model=BlockerOut)
def withdraw_blocker_resolution(
    case_id: int,
    blocker_id: int,
    data: BlockerWithdraw,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> BlockerOut:
    """The submitter withdraws a resolution that is waiting for Supervisor review."""
    return service.withdraw_blocker_resolution(db, principal, case_id, blocker_id, data, now=now)


# ---------------- current next action (EA-48) ----------------


@router.get("/{case_id}/actions", response_model=list[ActionOut])
def list_actions(
    case_id: int,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> list[ActionOut]:
    """The current action (if any) first, then completed actions, newest first."""
    result = service.list_actions(db, principal, case_id, now=now)
    db.commit()
    return result


@router.post("/{case_id}/actions", response_model=ActionOut, status_code=201)
def add_action(
    case_id: int,
    data: ActionCreate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> ActionOut:
    """Record the case's current action. 409 ACTION_ALREADY_ACTIVE if there is one."""
    return service.add_action(db, principal, case_id, data, now=now)


@router.patch("/{case_id}/actions/{action_id}", response_model=ActionOut)
def update_action(
    case_id: int,
    action_id: int,
    data: ActionUpdate,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> ActionOut:
    """Edit the active action's description, deadline or deadline source."""
    return service.update_action(db, principal, case_id, action_id, data, now=now)


@router.post("/{case_id}/actions/{action_id}/complete", response_model=ActionOut)
def complete_action(
    case_id: int,
    action_id: int,
    data: ActionComplete,
    principal: Principal = Depends(get_operations_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> ActionOut:
    """Complete the active action; it stays in history and its due state ends."""
    return service.complete_action(db, principal, case_id, action_id, data, now=now)


# ---------------- delayed-payment follow-up policy (Phase 3 R31) ----------------

late_policy_router = APIRouter(prefix="/api/late-payment-policy", tags=["Delayed payments"])


@late_policy_router.get("", response_model=LatePaymentPolicyOut)
def read_late_payment_policy(
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
) -> LatePaymentPolicyOut:
    """The current threshold; `configured` is false until an administrator sets one."""
    result = late_payment.read_policy(db, principal, now)
    db.commit()
    return result


@late_policy_router.get("/history", response_model=list[LatePaymentPolicyOut])
def late_payment_policy_history(
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
) -> list[LatePaymentPolicyOut]:
    result = late_payment.history(db, principal)
    db.commit()
    return result


@late_policy_router.put("", response_model=LatePaymentPolicyOut, deprecated=True)
def update_late_payment_policy(
    data: LatePaymentPolicyIn,
    principal: Principal = Depends(get_current_principal),
    db: Session = Depends(get_db),
    now: datetime = Depends(get_now),
    settings: Settings = Depends(get_settings),
) -> LatePaymentPolicyOut:
    """Account administrators only. Each change is a new retained version."""
    return late_payment.update_policy(
        db,
        principal,
        data,
        now=now,
        publication_required=settings.policy_publication_required,
    )
