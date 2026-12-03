from unittest.mock import MagicMock, patch
from uuid import uuid4

from app.modules.auth.adapters.local_identity_verifier import LocalIdentityVerifier


def test_verify_rehashes_when_needed():
    mock_accounts = MagicMock()
    mock_user = MagicMock()
    mock_user.password_hash = "outdated_hash"
    mock_user.user_id = uuid4()
    mock_user.active = True
    mock_accounts.find_credentials.return_value = mock_user

    verifier = LocalIdentityVerifier(accounts=mock_accounts)

    with patch("app.modules.auth.adapters.local_identity_verifier.password_hasher") as mock_hasher:
        mock_hasher.verify.return_value = True
        mock_hasher.check_needs_rehash.return_value = True

        result = verifier.verify("test_user", "plain_password")

        assert result == mock_user.user_id
        mock_accounts.replace_password_hash.assert_called_once()
