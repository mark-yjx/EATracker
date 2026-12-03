"""Create synthetic accounts and a demonstrator rule only in the browser-test database."""

from sqlalchemy import select

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.modules.accounts.models import OperationsTeam, User, UserCapability
from app.modules.auth.adapters.local_identity_verifier import hash_password
from app.modules.calculations.seed_demo_rules import seed_demo_rule


def main() -> None:
    settings = Settings()
    engine = make_engine(settings)
    if settings.environment != "test" or engine.url.database != "donut_e2e":
        raise SystemExit("E2E seeding requires test mode and the donut_e2e database")
    with make_session_factory(engine)() as db:
        team = db.scalar(
            select(OperationsTeam).where(OperationsTeam.name == "Disposable browser CI team")
        )
        if team is None:
            team = OperationsTeam(name="Disposable browser CI team")
            db.add(team)
            db.flush()
        foreign_team = db.scalar(
            select(OperationsTeam).where(OperationsTeam.name == "Disposable foreign browser team")
        )
        if foreign_team is None:
            foreign_team = OperationsTeam(name="Disposable foreign browser team")
            db.add(foreign_team)
            db.flush()
        for username, name, capability in (
            ("ci-e2e-ops", "CI browser account", "operations"),
            ("ci-e2e-target", "CI status demonstration", "operations"),
            ("ci-e2e-admin", "CI account administrator", "account_admin"),
            ("ci-e2e-supervisor", "CI rule supervisor", "ea_rule_admin"),
            ("ci-e2e-foreign", "CI foreign team account", "operations"),
        ):
            if db.scalar(select(User.id).where(User.username == username)):
                continue
            user = User(
                username=username,
                display_name=name,
                password_hash=hash_password("synthetic-ci-e2e-only"),
                operations_team_id=(foreign_team.id if username == "ci-e2e-foreign" else team.id)
                if capability == "operations"
                else None,
            )
            db.add(user)
            db.flush()
            db.add(UserCapability(user_id=user.id, capability=capability))
        seed_demo_rule(db)
        # Separate from the rule administrator: handover/calendar policy requires
        # Operations plus case_supervisor in this team's scope.
        for username in ("ci-e2e-case-supervisor", "ci-e2e-independent-reviewer"):
            if not db.scalar(select(User.id).where(User.username == username)):
                supervisor = User(
                    username=username,
                    display_name="CI independent supervisor",
                    password_hash=hash_password("synthetic-ci-e2e-only"),
                    operations_team_id=team.id,
                )
                db.add(supervisor)
                db.flush()
                db.add_all(
                    UserCapability(user_id=supervisor.id, capability=capability)
                    for capability in ("operations", "case_supervisor")
                )
        db.commit()
    engine.dispose()


if __name__ == "__main__":
    main()
