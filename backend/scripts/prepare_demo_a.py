"""Prepare additive, repeatable Progressive Demo A data for an existing account.

Shared deployment invokes this only after checking the installed release and
backing up its dedicated database. No accounts, passwords or existing cases change.
"""

import argparse
import json
from datetime import UTC, date, datetime

from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.session import make_engine
from app.modules.accounts.access import AccountReader
from app.modules.accounts.models import User
from app.modules.auth.models import AuthSession  # noqa: F401
from app.modules.calculations import service as calculations
from app.modules.calculations.models import CalculationRuleVersion
from app.modules.calculations.seed_demo_rules import DEMO_VERSION, seed_demo_rule
from app.modules.cases import service as cases
from app.modules.cases.schemas import BlockerCreate, CaseCreate, CaseUpdate, OutcomeIn
from app.modules.cases.workflow import Stage
from app.modules.comments import service as comments
from app.modules.comments.schemas import CommentCreate
from app.security.principal import Principal
from scripts.prepare_multi_user_demo import record_synthetic_final_payment

DATASET = "progressive-demo-a-v1"
SHARED_CONFIRMATION = "donut-demo-synthetic-data"
SAMPLES = (
    ("LIVE", "Leadership workshop - October delivery", "10", "60", 0, None),
    ("HISTORY", "Leadership workshop - approved payment", "10", "60", 1, None),
    (
        "HR",
        "Data strategy workshop - HR follow-up",
        "8",
        "90",
        2,
        "Awaiting the HR payment letter reference before payroll hand-off.",
    ),
    ("PAYROLL", "Finance for managers - payroll processing", "12", "80", 3, None),
    ("PAID", "Negotiation masterclass - payment recorded", "6", "100", 4, None),
    (
        "INPUTS",
        "Digital transformation - details to confirm",
        None,
        None,
        0,
        "Confirm approved hours and the agreed rate with the course coordinator.",
    ),
    ("REVIEW", "Executive coaching - rate exception", "8", "40", 0, None),
    ("REHEARSAL", "Leadership workshop - rehearsal case", "10", "60", 0, None),
)


def prepare_dataset(engine: Engine, username: str, *, payment_id_prefix: str = "AEA") -> dict:
    """One outer transaction contains every service commit and the rule insert.

    Service methods retain their normal transaction semantics inside savepoints.
    Failure anywhere rolls the complete dataset back; repeats preserve rehearsal edits.
    """
    report = {"dataset": DATASET, "created": 0, "existing": 0, "cases": []}
    with engine.begin() as connection:
        if engine.dialect.name == "postgresql":
            connection.execute(text("SELECT pg_advisory_xact_lock(73809241)"))
        elif engine.dialect.name == "sqlite":
            # Python's legacy SQLite mode does not BEGIN before a SAVEPOINT.
            connection.exec_driver_sql("BEGIN")
        with Session(bind=connection, join_transaction_mode="create_savepoint") as db:
            user_id = db.scalar(select(User.id).where(User.username == username))
            account = AccountReader(db).read_access(user_id) if user_id else None
            if (
                account is None
                or not account.active
                or "operations" not in account.capabilities
                or account.operations_team_id is None
            ):
                raise ValueError("Use an existing active Operations account with a team.")
            principal = Principal(account.user_id, account.operations_team_id, account.capabilities)
            other_rule = db.scalar(
                select(CalculationRuleVersion.id).where(
                    CalculationRuleVersion.version != DEMO_VERSION,
                    CalculationRuleVersion.effective_from <= date(2026, 10, 2),
                    CalculationRuleVersion.effective_to >= date(2026, 10, 1),
                )
            )
            if other_rule is not None:
                raise ValueError("Another EA rule overlaps the example dates; review it first.")
            seed_demo_rule(db)
            db.commit()
            for key, subject, hours, rate, advance, blocker in SAMPLES:
                case, created = cases.create_case(
                    db,
                    principal,
                    CaseCreate(
                        subject=f"Operations | {subject}",
                        description=(
                            "Operations payment case workbench. "
                            "Synthetic payment scenario for Alex, Morgan and their colleagues "
                            "to demonstrate ongoing follow-up and handover. "
                            "Names describe the walkthrough roles; "
                            "all payment details are fictional. "
                            "EA rate 45 is a demonstrator, not a client-approved rate."
                        ),
                        business_reference=f"DEMO-A-{key}",
                        approved_hours=hours,
                        agreed_rate=rate,
                        work_start_date=date(2026, 10, 1) if hours else None,
                        work_end_date=date(2026, 10, 2) if hours else None,
                        expected_pay_cycle="October 2026 - cycle 2",
                        ps_code="DEMO-PS-001",
                        chartfield="DEMO-OPS-2026",
                    ),
                    f"{DATASET}-{key}",
                    now=datetime.now(UTC),
                    payment_id_prefix=payment_id_prefix,
                )
                report["cases"].append(
                    {"key": key, "id": case.id, "payment_id": case.payment_id, "created": created}
                )
                if not created:
                    report["existing"] += 1
                    continue
                report["created"] += 1
                if hours and key != "LIVE":
                    calculations.calculate(
                        db, principal, case.id, case.version, now=datetime.now(UTC)
                    )
                if key == "HISTORY":
                    case = cases.update_case(
                        db,
                        principal,
                        case.id,
                        CaseUpdate(
                            expected_version=case.version,
                            agreed_rate="70",
                            reason="Synthetic example: coordinator confirmed the revised rate.",
                        ),
                        now=datetime.now(UTC),
                    )
                    calculations.calculate(
                        db, principal, case.id, case.version, now=datetime.now(UTC)
                    )
                for target in list(Stage)[1 : advance + 1]:
                    if target == Stage.PAID:
                        case = record_synthetic_final_payment(
                            db, principal, case, f"{DATASET}-{key}", dataset=DATASET
                        )
                        continue
                    case = cases.update_case(
                        db,
                        principal,
                        case.id,
                        CaseUpdate(
                            expected_version=case.version,
                            stage=target,
                            outcome=OutcomeIn(
                                source="Synthetic external confirmation",
                                reference=f"DEMO-A-{key}-{target.name}",
                                note="Example evidence only; no approval or payment is executed.",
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
                comments.add_comment(
                    db,
                    principal,
                    case.id,
                    CommentCreate(
                        body=(
                            "**Operations handover - Alex to Morgan**\n\n"
                            f"Reference: DEMO-A-{key}.\n\n"
                            "Alex has prepared the payment details for the team. "
                            "Morgan and colleagues can continue from the saved case.\n\n"
                            "- Review the payment inputs and calculation history.\n"
                            "- Check the current owner, stage and any outstanding blocker.\n"
                            "- Record the next action and external evidence before handover.\n\n"
                            "Synthetic rehearsal data; no real payment is authorised."
                        )
                    ),
                    now=datetime.now(UTC),
                )
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--username", required=True)
    parser.add_argument("--shared-demo-confirmation")
    args = parser.parse_args()
    settings = Settings()
    if (
        settings.environment == "production"
        and args.shared_demo_confirmation != SHARED_CONFIRMATION
    ):
        parser.error("Shared Demo preparation requires an explicit synthetic-data confirmation.")
    engine = make_engine(settings)
    try:
        print(
            json.dumps(
                prepare_dataset(engine, args.username, payment_id_prefix=settings.payment_id_prefix)
            )
        )
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
