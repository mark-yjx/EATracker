"""Add synthetic demo cases for an existing local development account.

    uv run python -m scripts.seed_cases --username ops-a

The account must already exist (see app.modules.accounts.provision), be active
and have the operations capability. Cases are created through the service
layer, so they get real Payment IDs, history and blockers. Running the command
again for the same account adds nothing. No existing data is changed or reset.
"""

import argparse
from datetime import UTC, datetime

from sqlalchemy import select

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.accounts.access import AccountReader
from app.modules.accounts.models import User
from app.modules.auth.models import AuthSession  # noqa: F401  (registers the table)
from app.modules.cases import service
from app.modules.cases.schemas import BlockerCreate, CaseCreate, CaseUpdate, OutcomeIn
from app.modules.cases.workflow import Stage
from app.security.principal import Principal

STAGES = list(Stage)[:5]  # Requested .. Paid

# (reference, subject, hours, rate, stages to advance, blocker). All values are synthetic.
SAMPLES = [
    ("SOW-2026-014", "Leadership short course - delivery", "20", "300", 0, None),
    ("SOW-2026-014", "Leadership short course - marking", "6", "300", 1, None),
    (
        "SOW-2026-021",
        "Data strategy workshop - day 1",
        "8",
        "280",
        2,
        "Waiting for HR to confirm the payment letter",
    ),
    ("SOW-2026-021", "Data strategy workshop - day 2", "8", "280", 2, None),
    (
        "SOW-2026-027",
        "Finance for non-finance managers",
        "16",
        "320",
        3,
        "No Salaries ticket number received",
    ),
    ("SOW-2026-030", "Negotiation masterclass", "12", "350", 4, None),
    ("SOW-2026-033", "Digital transformation - module 3", None, None, 0, None),
    ("SOW-2026-035", "Executive coaching block", "10", "400", 1, "Approved hours differ from SOW"),
]


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Add synthetic demo cases for a local development account."
    )
    parser.add_argument("--username", required=True)
    args = parser.parse_args()
    settings = Settings()
    if settings.environment != "development":
        parser.error("Demo cases can be seeded only in the development environment")
    engine = make_engine(settings)
    try:
        with make_session_factory(engine)() as db:
            user_id = db.scalar(select(User.id).where(User.username == args.username))
            account = AccountReader(db).read_access(user_id) if user_id else None
            if account is None or not account.active:
                parser.error("No active account with that username")
            if "operations" not in account.capabilities or account.operations_team_id is None:
                parser.error("The account needs the operations capability and a team")
            principal = Principal(account.user_id, account.operations_team_id, account.capabilities)
            added = 0
            for index, (reference, subject, hours, rate, advance, blocker) in enumerate(SAMPLES):
                now = datetime.now(UTC)
                case, created = service.create_case(
                    db,
                    principal,
                    CaseCreate(
                        subject=subject,
                        description="Synthetic demo case.",
                        business_reference=reference,
                        approved_hours=hours,
                        agreed_rate=rate,
                    ),
                    f"seed-case-{index:03d}",
                    now=now,
                    payment_id_prefix=settings.payment_id_prefix,
                )
                if not created:
                    continue
                added += 1
                for target in STAGES[1 : advance + 1]:
                    case = service.update_case(
                        db,
                        principal,
                        case.id,
                        CaseUpdate(
                            expected_version=case.version,
                            stage=target,
                            outcome=OutcomeIn(
                                source="Seed data (synthetic)", reference=f"DEMO-{1000 + index}"
                            ),
                        ),
                        now=datetime.now(UTC),
                    )
                if blocker:
                    service.add_blocker(
                        db,
                        principal,
                        case.id,
                        BlockerCreate(description=blocker),
                        now=datetime.now(UTC),
                    )
            db.commit()
        print(f"Added {added} synthetic case(s); {len(SAMPLES) - added} already existed.")
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
