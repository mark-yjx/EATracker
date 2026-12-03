import pytest
from pydantic import ValidationError

from app.core.config import Settings


def test_config_raises_error_if_no_origins():
    with pytest.raises(ValidationError) as exc_info:
        Settings(
            database_url="postgresql+psycopg://donut:local-development-only@localhost:55432/donut",
            allowed_origins=[],
        )
        assert "At least one explicit browser origin is required" in str(exc_info.value)


def test_config_raises_error_if_no_origins_have_path():
    with pytest.raises(ValidationError) as exc_info:
        Settings(
            database_url="postgresql+psycopg://donut:local-development-only@localhost:55432/donut",
            allowed_origins=["http://127.0.0.1:8000/abc"],
        )
        assert "Origins must be exact scheme://host[:port] values" in str(exc_info.value)


def test_config_raises_error_on_idle_timeout():
    with pytest.raises(ValidationError) as exc_info:
        Settings(
            database_url="postgresql+psycopg://donut:local-development-only@localhost:55432/donut",
            allowed_origins=["http://127.0.0.1:8000"],
            session_idle_seconds=10000,
            session_absolute_seconds=5000,
        )
        assert "Idle expiry cannot exceed absolute expiry" in str(exc_info.value)


def test_config_raises_error_on_production():
    with pytest.raises(ValidationError) as exc_info:
        Settings(
            environment="production",
            database_url="sqlite:///:memory",
            allowed_origins=["https://donut.com"],
            session_idle_seconds=1800,
            session_absolute_seconds=28800,
        )
        assert "Application runtime requires PostgreSQL with psycopg" in str(exc_info.value)
