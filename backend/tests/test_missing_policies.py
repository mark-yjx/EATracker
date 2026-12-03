from unittest.mock import MagicMock

import pytest

from app.core.errors import ApiError
from app.security.policies import require_operations


def test_require_operations_without_team():
    principal = MagicMock()
    principal.capabilities = ["operations"]
    principal.operations_team_id = None

    with pytest.raises(ApiError) as exc_info:
        require_operations(principal)
    assert "Operations team access is required" in exc_info.value.message
