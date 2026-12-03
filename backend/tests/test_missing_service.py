from uuid import uuid4

import pytest

from app.core.errors import ApiError
from app.modules.accounts import service


def test_list_accounts_invalid_pagination(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:

        class MockPrincipal:
            def __init__(self):
                self.user_id = uuid4()
                self.capabilities = {"account_admin"}

        principal = MockPrincipal()

        with pytest.raises(ValueError) as exc:
            service.list_accounts(db, principal, limit=0, offset=0)
        assert "Invalid account pagination" in str(exc.value)


def test_read_case_owner_not_found(runtime):
    SessionLocal = runtime["factory"]
    with SessionLocal() as db:

        class MockPrincipal:
            def __init__(self):
                self.user_id = uuid4()
                self.capabilities = {"operations"}
                self.operations_team_id = uuid4()

        principal = MockPrincipal()

        with pytest.raises(ApiError) as exc:
            service.read_case_owner(
                db, principal, case_team_id=principal.operations_team_id, owner_user_id=uuid4()
            )

        assert "recorded case owner was not found" in exc.value.message
