"""Idempotently provision the explicitly synthetic local Demo EA rule."""

from datetime import UTC, date, datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.session import make_engine
from app.modules.calculations.models import CalculationRuleVersion

DEMO_VERSION = "EA-DEMO-SYNTHETIC-2026"
DEMO_RATE = Decimal("45.0000")
DEMO_FROM = date(2026, 1, 1)
DEMO_TO = date(2026, 12, 31)
DEMO_CREATED_AT = datetime(2026, 10, 10, tzinfo=UTC)


def seed_demo_rule(db: Session) -> bool:
    """Insert the local synthetic rule once; never update or replace a rule."""
    existing = db.scalar(
        select(CalculationRuleVersion).where(CalculationRuleVersion.version == DEMO_VERSION)
    )
    if existing is not None:
        same_rule = (
            existing.ea_rate == DEMO_RATE
            and existing.effective_from == DEMO_FROM
            and existing.effective_to == DEMO_TO
            and existing.business_validation_status == "demonstrator"
        )
        if not same_rule:
            raise ValueError("The synthetic Demo rule version already exists with different data.")
        return False

    db.add(
        CalculationRuleVersion(
            version=DEMO_VERSION,
            ea_rate=DEMO_RATE,
            effective_from=DEMO_FROM,
            effective_to=DEMO_TO,
            business_validation_status="demonstrator",
            created_at=DEMO_CREATED_AT,
        )
    )
    db.flush()
    return True


def main() -> None:
    settings = Settings()
    if settings.environment != "development":
        raise SystemExit("Synthetic Demo rules may only be seeded in development.")

    engine = make_engine(settings)
    try:
        with Session(engine) as db:
            inserted = seed_demo_rule(db)
            db.commit()
    finally:
        engine.dispose()

    action = "Seeded" if inserted else "Already present"
    print(f"{action} {DEMO_VERSION} (synthetic demonstrator; not a confirmed EA rate).")


if __name__ == "__main__":  # pragma: no cover
    main()
