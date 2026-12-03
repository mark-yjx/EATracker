"""Seed one synthetic rule in the disposable isolated CD database."""

from datetime import UTC, date, datetime
import secrets

from app.core.config import Settings
from app.db.session import make_engine
from app.modules.calculations.models import CalculationRuleVersion
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password
from sqlalchemy.orm import Session


def main() -> None:
    settings = Settings()
    engine = make_engine(settings)
    try:
        with Session(engine) as database:
            team = OperationsTeam(name="Disposable SMTP validation team")
            database.add(team)
            database.flush()
            owner = User(
                username="smtp-cd-owner",
                display_name="Disposable SMTP owner",
                password_hash=hash_password(secrets.token_urlsafe(48)),
                operations_team_id=team.id,
            )
            database.add(owner)
            database.flush()
            database.add(UserCapability(user_id=owner.id, capability="operations"))
            database.add(
                CalculationRuleVersion(
                    version="EA-CD-VALIDATION",
                    ea_rate="200.0000",
                    effective_from=date(2026, 1, 1),
                    effective_to=date(2026, 12, 31),
                    business_validation_status="demonstrator",
                    created_at=datetime(2026, 1, 1, tzinfo=UTC),
                )
            )
            database.commit()
    finally:
        engine.dispose()
    print("Seeded synthetic CD calculation rule")


if __name__ == "__main__":
    main()
