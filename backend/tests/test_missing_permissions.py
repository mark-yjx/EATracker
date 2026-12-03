import pytest
from sqlalchemy import create_engine

from app.modules.audit.permissions import verify_history_writer


def test_verify_history_writer_raises_on_non_postgres():
    engine = create_engine("sqlite:///:memory:")
    with engine.connect() as connection:
        with pytest.raises(ValueError) as exc_info:
            verify_history_writer(connection)

        assert "History writer privileges require PostgreSQL verification" in str(exc_info.value)
