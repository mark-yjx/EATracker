from unittest.mock import MagicMock

import pytest
from sqlalchemy import create_engine

from app.modules.calculations.permissions import verify_calculation_runtime


def test_verify_calculation_runtime_non_postgres():
    engine = create_engine("sqlite:///:memory:")
    with engine.connect() as connection:
        with pytest.raises(ValueError) as exc:
            verify_calculation_runtime(connection)
        assert "Calculation privileges require PostgreSQL verification" in str(exc.value)


def test_verify_calculation_runtime_elevated_user():
    mock_connection = MagicMock()
    mock_connection.dialect.name = "postgresql"
    mock_identity = {"can_elevate": True, "owns_schema": False, "owns_database": False}
    mock_connection.execute.return_value.mappings.return_value.one_or_none.return_value = (
        mock_identity
    )
    with pytest.raises(ValueError) as exc:
        verify_calculation_runtime(mock_connection)
    assert "Calculation runtime must be a non-owner, non-elevated role" in str(exc.value)
