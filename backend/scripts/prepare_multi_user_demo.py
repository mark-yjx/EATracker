"""Prepare repeatable synthetic accounts and Cases for local multi-user demos.

Run only in the development environment. New account passwords are requested
through hidden terminal input and are never printed or persisted in plaintext.
Existing accounts and Cases are not reset or overwritten.
"""

import argparse
import base64
import getpass
import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from uuid import UUID, uuid4

from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.session import make_engine
from app.modules.accounts.locking import lock_account_changes
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.allocations import store as allocations
from app.modules.allocations.contracts import AllocationLine, DraftContent
from app.modules.auth.adapters.local_identity_verifier import hash_password
from app.modules.auth.models import AuthSession  # noqa: F401 (registers the table)
from app.modules.cases import financial
from app.modules.cases import service as cases
from app.modules.cases.models import IdempotencyKey
from app.modules.cases.schemas import BlockerCreate, CaseCreate, CaseOut, CaseUpdate, OutcomeIn
from app.modules.cases.workflow import Stage
from app.modules.payment_intake import service as payment_intake
from app.modules.payment_intake.schemas import FilePreviewIn, PaymentConfirmIn
from app.security.principal import Principal

DATASET = "sprint2-multi-user-demo-v1"
TEAM_NAME = "Sprint 2 Demo Operations"
OTHER_TEAM_NAME = "Sprint 2 Demo Other Operations"

# These are the existing server-side capabilities, not new business roles.
# Ops accounts share a team; the combined account explicitly has both capabilities.
ACCOUNT_PROFILES = (
    ("ops_a", "s2-demo-ops-a", "Demo Ops A", TEAM_NAME, ("operations",)),
    ("ops_b", "s2-demo-ops-b", "Demo Ops B", TEAM_NAME, ("operations",)),
    (
        "deactivation_target",
        "s2-demo-ops-target",
        "Demo Ops Deactivation Target",
        TEAM_NAME,
        ("operations",),
    ),
    ("admin_only", "s2-demo-admin-only", "Demo Account Admin", None, ("account_admin",)),
    (
        "ops_admin",
        "s2-demo-ops-admin",
        "Demo Operations and Account Admin",
        TEAM_NAME,
        ("operations", "account_admin"),
    ),
    ("foreign_ops", "s2-demo-foreign-ops", "Demo Other-Team Ops", OTHER_TEAM_NAME, ("operations",)),
)

# owner key, reference suffix, subject, approved hours, agreed rate, target stage index,
# blocker. These are synthetic scenarios, not customer records or workflow approval.
SAMPLES = (
    ("ops_a", "LIVE", "Leadership workshop - ready to calculate", "10", "60", 0, None),
    ("ops_b", "APPROVED", "Data strategy workshop - approved", "8", "90", 1, None),
    (
        "ops_a",
        "HR",
        "Finance workshop - waiting for HR",
        "12",
        "80",
        2,
        "Synthetic blocker: confirm the HR reference before the next hand-off.",
    ),
    ("ops_b", "PAYROLL", "Negotiation masterclass - payroll", "6", "100", 3, None),
    ("ops_a", "PAID", "Leadership short course - result recorded", "5", "75", 4, None),
    (
        "deactivation_target",
        "INCOMPLETE",
        "Case with details to complete",
        None,
        None,
        0,
        "Synthetic blocker: add the missing approved hours and rate.",
    ),
    (
        "ops_admin",
        "LONG",
        "Long-content Case for layout and search checks",
        "4",
        "55",
        1,
        None,
    ),
    ("foreign_ops", "OTHER-TEAM", "Other-team Case for isolation checks", "7", "65", 0, None),
)


@dataclass(frozen=True, slots=True)
class DemoAccount:
    user_id: UUID
    username: str
    active: bool
    operations_team_id: UUID | None
    capabilities: frozenset[str]


def _team(db: Session, name: str) -> OperationsTeam:
    team = db.scalar(select(OperationsTeam).where(OperationsTeam.name == name))
    if team is None:
        team = OperationsTeam(name=name)
        db.add(team)
        db.flush()
    return team


def _validated_password(username: str, password_provider: Callable[[str], str]) -> str:
    password = password_provider(username)
    if not isinstance(password, str) or not 12 <= len(password) <= 1024:
        raise ValueError(f"Password for {username} must contain 12–1024 characters.")
    return password


def seed_accounts(
    engine: Engine,
    password_provider: Callable[[str], str],
    *,
    profiles: Sequence[tuple[str, str, str, str | None, tuple[str, ...]]] = ACCOUNT_PROFILES,
    require_existing_teams: bool = False,
) -> dict[str, DemoAccount]:
    """Create missing demo accounts while preserving all existing account state."""
    users: dict[str, DemoAccount] = {}
    with Session(engine) as db:
        # Account capability writers must share the same guard as the account module.
        lock_account_changes(db)
        teams = {}
        for name in sorted({profile[3] for profile in profiles if profile[3] is not None}):
            team = db.scalar(select(OperationsTeam).where(OperationsTeam.name == name))
            if team is None and require_existing_teams:
                raise ValueError("Select an existing synthetic demo team; no account was changed.")
            teams[name] = team or _team(db, name)
        db.flush()

        for key, username, display_name, team_name, capabilities in profiles:
            team_id = teams[team_name].id if team_name else None
            user = db.scalar(select(User).where(User.username == username))
            if user is not None:
                existing_capabilities = frozenset(
                    db.scalars(
                        select(UserCapability.capability).where(UserCapability.user_id == user.id)
                    )
                )
                if user.operations_team_id != team_id or existing_capabilities != frozenset(
                    capabilities
                ):
                    raise ValueError(
                        f"Existing demo account {username} has a different team or capability "
                        "set; "
                        "no account was changed."
                    )
                users[key] = DemoAccount(
                    user_id=user.id,
                    username=user.username,
                    active=user.active,
                    operations_team_id=user.operations_team_id,
                    capabilities=existing_capabilities,
                )
                continue

            password = _validated_password(username, password_provider)
            user = User(
                username=username,
                display_name=display_name,
                password_hash=hash_password(password),
                active=True,
                operations_team_id=team_id,
            )
            db.add(user)
            db.flush()
            db.add_all(
                UserCapability(user_id=user.id, capability=capability)
                for capability in capabilities
            )
            users[key] = DemoAccount(
                user_id=user.id,
                username=user.username,
                active=user.active,
                operations_team_id=user.operations_team_id,
                capabilities=frozenset(capabilities),
            )
        db.commit()
    return users


def _case_description(key: str) -> str:
    base = (
        f"Synthetic Sprint 2 demo scenario {key}. All organisations, payment details, "
        "references and amounts are fictional. This record is for workflow, search, "
        "history and access-control rehearsal only; it does not authorise a payment."
    )
    if key == "LONG":
        # Intentionally long but within the Case API's 2,000-character limit.
        base += " Additional synthetic layout text for scrolling and wrapping checks." * 18
    return base


def _create_payload(key: str, subject: str, hours: str | None, rate: str | None) -> CaseCreate:
    return CaseCreate(
        subject=f"S2 Demo | {subject}",
        description=_case_description(key),
        business_reference=f"S2-DEMO-{key}",
        approved_hours=hours,
        agreed_rate=rate,
        work_start_date=date(2026, 10, 1) if hours is not None else None,
        work_end_date=date(2026, 10, 2) if hours is not None else None,
        expected_pay_cycle="Synthetic demo cycle",
        ps_code="S2-DEMO-PS",
        chartfield="S2-DEMO-CHART",
    )


def record_synthetic_final_payment(
    db: Session, principal: Principal, case: CaseOut, key: str, *, dataset: str = DATASET
) -> CaseOut:
    """Exercise the same evidence/ledger/confirmation gates as an Operations user.

    The enclosing preparation transaction owns all savepoints. Every source and
    reason identifies this as a synthetic fixture, never a real execution claim.
    """
    now = datetime.now(UTC)
    raw = (
        "Transaction ID,Internal Payment ID,SOW Reference,Chartfield,Amount,Currency,"
        "Payment Date,Payment Completion\n"
        f"{key},{case.payment_id},{case.business_reference},{case.chartfield},100.00,AUD,"
        "2026-10-05,final\n"
    )
    preview = payment_intake.preview_file(
        db,
        principal,
        FilePreviewIn(
            source_name="Synthetic demonstration payroll",
            source_context=dataset,
            source_kind="synthetic",
            amount_basis="above_ea_supplement",
            currency="AUD",
            coverage_status="partial",
            file_name="synthetic-final-payment.csv",
            file_format="csv",
            content_base64=base64.b64encode(raw.encode()).decode(),
        ),
        now=now,
    )
    recorded = payment_intake.confirm(
        db,
        principal,
        preview.id,
        PaymentConfirmIn(
            selected_row_ids=[row.row_id for row in preview.rows], keep_separate_row_ids=[]
        ),
        now=now,
    )
    payment_id = recorded.rows[0].actual_payment_id
    if payment_id is None:
        raise ValueError("The synthetic final-payment evidence was not recorded.")
    snapshot = allocations.read_snapshot(db, principal, payment_id)
    draft_id = uuid4()
    allocations.save_draft_in_transaction(
        db,
        principal,
        DraftContent(
            payment_id=payment_id,
            source_token=snapshot.source.semantic_token,
            allocation_version=snapshot.version,
            currency="AUD",
            lines=(
                AllocationLine(
                    case_id=case.id,
                    amount="100.00",
                    attribution=f"Synthetic demonstration obligation {case.business_reference}.",
                ),
            ),
            reason="Synthetic final-payment allocation for local workflow rehearsal.",
        ),
        draft_id=draft_id,
        expected_version=0,
        operation_id=f"{key}-allocation-draft",
        now=now,
    )
    proposal = allocations.submit_proposal_in_transaction(
        db,
        principal,
        draft_id=draft_id,
        expected_draft_version=1,
        operation_id=f"{key}-allocation-submit",
        now=now,
    )
    allocations.apply_proposal_in_transaction(
        db,
        principal,
        proposal_id=proposal.resource_id,
        expected_event_version=proposal.version,
        operation_id=f"{key}-allocation-apply",
        now=now,
    )
    financial.perform(
        db,
        principal,
        case.id,
        "payment_confirmed",
        financial.PaymentCompletionIn(
            operation_id=f"{key}-payment-completion",
            expected_version=case.version,
            evidence_ids=[payment_id],
            reason="Synthetic final execution evidence for demonstration only.",
        ),
        now,
    )

    return cases.case_out(db, cases.get_case(db, principal, case.id), now=now)


def prepare_cases(engine: Engine, users: dict[str, DemoAccount], *, payment_id_prefix: str) -> dict:
    """Add the synthetic cases and history; reruns preserve rehearsal changes."""
    report = {"dataset": DATASET, "created": 0, "existing": 0, "cases": []}
    with engine.begin() as connection:
        if engine.dialect.name == "postgresql":
            connection.execute(text("SELECT pg_advisory_xact_lock(73809242)"))
        elif engine.dialect.name == "sqlite":
            # Python's legacy SQLite mode may otherwise release a SAVEPOINT too early.
            connection.exec_driver_sql("BEGIN")
        with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
            for owner_key, suffix, subject, hours, rate, target_stage, blocker in SAMPLES:
                user = users[owner_key]
                principal = Principal(user.user_id, user.operations_team_id, user.capabilities)
                key = f"{DATASET}-{suffix}"
                existing_key = db.scalar(
                    select(IdempotencyKey).where(
                        IdempotencyKey.user_id == user.user_id,
                        IdempotencyKey.operation == cases.CREATE_OPERATION,
                        IdempotencyKey.key == key,
                    )
                )
                if not user.active and existing_key is None:
                    raise ValueError(
                        f"Demo owner {user.username} is inactive and its Case is not seeded; "
                        "reactivate it before the initial preparation."
                    )

                case, created = cases.create_case(
                    db,
                    principal,
                    _create_payload(suffix, subject, hours, rate),
                    key,
                    now=datetime.now(UTC),
                    payment_id_prefix=payment_id_prefix,
                )
                report["cases"].append(
                    {
                        "reference": f"S2-DEMO-{suffix}",
                        "payment_id": case.payment_id,
                        "owner": user.username,
                        "created": created,
                    }
                )
                if not created:
                    report["existing"] += 1
                    continue
                report["created"] += 1

                for target in list(Stage)[1 : target_stage + 1]:
                    if target == Stage.PAID:
                        case = record_synthetic_final_payment(db, principal, case, key)
                        continue
                    case = cases.update_case(
                        db,
                        principal,
                        case.id,
                        CaseUpdate(
                            expected_version=case.version,
                            stage=target,
                            outcome=OutcomeIn(
                                source="Synthetic demo fixture",
                                reference=f"S2-DEMO-{suffix}-{target.name}",
                                note=(
                                    "Example record only; no external approval or payment occurred."
                                ),
                            ),
                        ),
                        now=datetime.now(UTC),
                    )
                if blocker:
                    cases.add_blocker(
                        db,
                        principal,
                        case.id,
                        BlockerCreate(expected_version=case.version, description=blocker),
                        now=datetime.now(UTC),
                    )
    return report


def prepare_demo(
    engine: Engine,
    password_provider: Callable[[str], str],
    *,
    payment_id_prefix: str = "AEA",
) -> dict:
    users = seed_accounts(engine, password_provider)
    return prepare_cases(engine, users, payment_id_prefix=payment_id_prefix)


def _prompt_password(username: str) -> str:
    while True:
        password = getpass.getpass(f"New synthetic password for {username}: ")
        confirmation = getpass.getpass("Confirm password: ")
        if password == confirmation:
            return password
        print("Passwords do not match; try again.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.parse_args()
    settings = Settings()
    if settings.environment != "development":
        parser.error("Multi-user demo preparation is available only in development.")
    engine = make_engine(settings)
    try:
        report = prepare_demo(
            engine, _prompt_password, payment_id_prefix=settings.payment_id_prefix
        )
        print(json.dumps(report, sort_keys=True))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
