from sqlalchemy import create_engine

from app.core.config import Settings
from app.db.session import make_engine, make_session_factory


def test_make_engine_with_sql():
    settings = Settings(
        environment="test",
        database_url="sqlite:///:memory:",
        allowed_origins=["http://localhost:8000"],
    )
    engine = make_engine(settings)
    assert engine is not None
    with engine.connect() as conn:
        result = conn.exec_driver_sql("SELECT 1")
        assert result.scalar() == 1


def test_make_session_factory():
    engine = create_engine("sqlite:///:memory:")
    factory = make_session_factory(engine)
    assert factory is not None
    with factory() as session:
        assert session is not None
