"""Loopback-only synthetic receiver for the disposable browser acceptance database."""

import uvicorn
from sqlalchemy import select

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory
from app.main import create_app
from app.modules.accounts.models import User


def application():
    settings = Settings()
    engine = make_engine(settings)
    if (
        settings.environment != "test"
        or engine.url.database != "donut_e2e"
        or engine.url.host not in {"127.0.0.1", "localhost", "postgres"}
    ):
        raise RuntimeError("Phase 3 serving requires the isolated synthetic database")
    with make_session_factory(engine)() as db:
        user = db.scalar(select(User).where(User.username == "ci-e2e-ops"))
        if user is None:
            raise RuntimeError("Seed the synthetic accounts first")
        settings = Settings.model_validate(
            {
                **settings.model_dump(),
                "email_intake_enabled": True,
                "email_intake_token": "synthetic-phase3-receiver-credential-only",
                "email_intake_user_id": user.id,
                "email_intake_team_id": user.operations_team_id,
                "email_intake_recipient": "phase3-replacement@synthetic.example",
            }
        )
    return create_app(settings, engine=engine)


if __name__ == "__main__":
    uvicorn.run(application(), host="127.0.0.1", port=8000)
