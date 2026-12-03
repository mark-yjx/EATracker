from datetime import UTC, datetime, timedelta
from unittest.mock import MagicMock
from uuid import uuid4

from app.modules.auth.adapters.opaque_session_authenticator import OpaqueSessionAuthenticator


def test_authenticate_with_user_activity():
    mock_store = MagicMock()
    mock_accounts = MagicMock()
    mock_clock = MagicMock()

    session_id = uuid4()
    user_id = uuid4()

    now_time = datetime.now(UTC)
    mock_clock.return_value = now_time

    mock_initial = MagicMock(user_id=user_id)
    mock_session = MagicMock(id=session_id)
    mock_session.revoked_at = None
    mock_session.expires_at = now_time + timedelta(hours=1)
    mock_session.last_activity_at = now_time

    mock_store.find.side_effect = [mock_initial, mock_session]

    mock_account = MagicMock(
        user_id=user_id, active=True, operations_team_id=uuid4(), capabilities=["operations"]
    )
    mock_accounts.read_access.return_value = mock_account

    authenticator = OpaqueSessionAuthenticator(
        store=mock_store, accounts=mock_accounts, clock=mock_clock, idle_seconds=1800
    )

    result = authenticator.authenticate("fake_token", user_activity=True)

    mock_store.touch.assert_called_once_with(session_id, now_time)
    assert result is not None
