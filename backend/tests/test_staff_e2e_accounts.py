import pytest
from sqlalchemy import select

from app.modules.accounts.models import User
from scripts.prepare_multi_user_demo import seed_accounts
from scripts.prepare_staff_e2e_accounts import profiles


def test_staff_matrix_is_individual_scoped_and_repeatable(runtime):
    planned = profiles("Synthetic Operations")
    users = seed_accounts(
        runtime["engine"],
        lambda _: "Synthetic-OPS-e2e-test-only",
        profiles=planned,
        require_existing_teams=True,
    )
    assert len(users) == 6 and len({user.user_id for user in users.values()}) == 6
    assert sum("case_supervisor" in user.capabilities for user in users.values()) == 2
    assert all(user.operations_team_id == runtime["team_id"] for user in users.values())
    assert all("account_admin" not in user.capabilities for user in users.values())

    def no_prompt(_):
        raise AssertionError("Existing staff passwords must not be reset")

    assert (
        seed_accounts(runtime["engine"], no_prompt, profiles=planned, require_existing_teams=True)
        == users
    )
    with pytest.raises(ValueError, match="different team"):
        seed_accounts(
            runtime["engine"],
            no_prompt,
            profiles=profiles("Other synthetic team"),
            require_existing_teams=True,
        )


def test_wrong_environment_team_creates_no_staff_accounts(runtime):
    def no_prompt(_):
        raise AssertionError("No credential should be requested for an unknown team")

    with pytest.raises(ValueError, match="existing synthetic demo team"):
        seed_accounts(
            runtime["engine"],
            no_prompt,
            profiles=profiles("Unknown customer team"),
            require_existing_teams=True,
        )
    with runtime["factory"]() as db:
        assert db.scalar(select(User).where(User.username.like("staff-e2e-%"))) is None
