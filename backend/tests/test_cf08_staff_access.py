"""Local synthetic proof only: individual logins do not imply hosted staff readiness."""

import pytest
from sqlalchemy import select
from test_review_policy import confirmation

from app.modules.accounts.models import User
from scripts.prepare_multi_user_demo import seed_accounts
from scripts.prepare_staff_e2e_accounts import profiles


def test_six_staff_identities_login_independently_without_admin_capability(runtime, sign_in):
    planned = profiles("Synthetic Operations")
    users = seed_accounts(
        runtime["engine"],
        lambda _: "Synthetic-test-password-123!",
        profiles=planned,
        require_existing_teams=True,
    )
    sessions = [sign_in(row[1]) for row in planned]
    assert len({api.user_id for api in sessions}) == 6
    assert len(users) == 6
    for api in sessions:
        assert api.get("/api/cases?limit=1").status_code == 200
        assert api.get("/api/settings/policies").status_code == 200
        assert api.put("/api/review-policy/confirmation", json=confirmation()).status_code == 403
    assert sum("case_supervisor" in user.capabilities for user in users.values()) == 2
    assert all("account_admin" not in user.capabilities for user in users.values())


def test_staff_preparation_rejects_team_mismatch_without_resetting_identity(runtime):
    planned = profiles("Synthetic Operations")
    seed_accounts(
        runtime["engine"],
        lambda _: "Synthetic-test-password-123!",
        profiles=planned,
        require_existing_teams=True,
    )
    with runtime["factory"]() as db:
        before = {
            row.username: (row.id, row.password_hash, row.active)
            for row in db.scalars(select(User).where(User.username.like("staff-e2e-%")))
        }
    with pytest.raises(ValueError, match="different team"):
        seed_accounts(
            runtime["engine"],
            lambda _: pytest.fail("Must not request replacement credentials"),
            profiles=profiles("Other synthetic team"),
            require_existing_teams=True,
        )
    with runtime["factory"]() as db:
        after = {
            row.username: (row.id, row.password_hash, row.active)
            for row in db.scalars(select(User).where(User.username.like("staff-e2e-%")))
        }
    assert before == after
