from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.modules.calculations import service


def test_select_rule_invalid_dates():
    mock_db = MagicMock()
    mock_case = MagicMock()
    mock_case.work_start_date = None
    mock_case.work_end_date = None

    result, issues = service._select_rule(mock_db, mock_case)
    assert result is None
    assert issues == ()


def test_result_out_incomplete_snapshot():
    mock_row = MagicMock()
    mock_row.rule_version_id = uuid4()
    mock_row.rule_version = None
    mock_row.ea_rate = None

    with pytest.raises(ValueError) as exc:
        service.result_out(mock_row)
    assert "A calculation rule snapshot is incomplete." in str(exc.value)
