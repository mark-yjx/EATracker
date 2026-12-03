from unittest.mock import MagicMock, patch

import pytest

from app.runtime_provisioning import apply_runtime_grants


def test_apply_runtime_grants_no_schema():
    mock_conn = MagicMock()
    mock_conn.scalar.return_value = None

    with pytest.raises(RuntimeError) as exc:
        apply_runtime_grants(mock_conn, "test_role")
    assert "require a selected database schema" in str(exc.value)


def test_apply_runtime_grants_missing_placeholder():
    mock_conn = MagicMock()
    mock_conn.scalar.return_value = "public"
    with patch("pathlib.Path.read_text", return_value="GRANT SELECT ON ALL TABLES TO dummy_role;"):
        with pytest.raises(RuntimeError) as exc:
            apply_runtime_grants(mock_conn, "test_role")
        assert "Unexpected runtime-role placeholder" in str(exc.value)
