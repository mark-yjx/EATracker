from unittest.mock import MagicMock
from uuid import uuid4

from app.modules.auth.service import SessionService


def test_revoke_all_calls_store():
    mock_store = MagicMock()
    mock_clock = MagicMock()

    service = SessionService(
        store=mock_store,
        accounts=MagicMock(),
        verifier=MagicMock(),
        clock=mock_clock,
        absolute_seconds=3600,
    )
    user_id = uuid4()
    service.revoke_all(user_id)
    mock_store.revoke_for_user.assert_called_once_with(user_id, mock_clock.return_value)
