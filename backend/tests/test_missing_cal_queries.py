from datetime import date
from unittest.mock import MagicMock

from app.modules.calculations.queries import covering_rules


def test_covering_rules():
    mock_db = MagicMock()
    mock_db.scalars.return_value = []
    result = covering_rules(db=mock_db, start=date(2026, 1, 1), end=date(2026, 1, 31))
    assert result == []
    assert mock_db.scalars.called
