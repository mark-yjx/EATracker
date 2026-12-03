"""Serve the real app with disposable SQLite and the S2-02 account matrix.

Run with backend/.venv/Scripts/python.exe. No shared database or existing account
is accessed. The public synthetic password below belongs only to this fixture.
"""

import sys
from pathlib import Path
from tempfile import TemporaryDirectory

REPOSITORY = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPOSITORY / "backend"))

import uvicorn  # noqa: E402
from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from app.core.config import Settings  # noqa: E402
from app.db.session import make_engine  # noqa: E402
from app.main import create_app  # noqa: E402
from scripts.prepare_multi_user_demo import prepare_demo  # noqa: E402


def main():
    with TemporaryDirectory(prefix="donut-auth-38-") as directory:
        settings = Settings(
            environment="test",
            database_url="sqlite:///" + (Path(directory) / "verification.sqlite").as_posix(),
            allowed_origins=["http://127.0.0.1:5173"],
        )
        engine = make_engine(settings)
        config = Config(str(REPOSITORY / "backend" / "alembic.ini"))
        with engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
        prepare_demo(
            engine,
            lambda _username: "Synthetic-Auth-Verification-38!",
            payment_id_prefix=settings.payment_id_prefix,
        )
        try:
            uvicorn.run(create_app(settings, engine=engine), host="127.0.0.1", port=8000)
        finally:
            engine.dispose()


if __name__ == "__main__":
    main()
