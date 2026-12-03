"""S2-03: combined accounts keep two independent, server-enforced capabilities.

Use real sign-in and protected APIs. Capability changes below simulate controlled
maintenance in the disposable test database; there is no role-editing HTTP API.
"""

import pytest
from case_helpers import create, error_of, fetch, history, patch
from sqlalchemy import delete

from app.modules.accounts.locking import lock_account_changes
from app.modules.accounts.models import User, UserCapability


@pytest.fixture
def combined_sessions(runtime, sign_in):
    with runtime["factory"]() as db:
        db.add(UserCapability(user_id=runtime["users"]["ops-a"], capability="account_admin"))
        db.commit()
    return sign_in("ops-a"), sign_in("ops-a")


def test_combined_account_has_both_capabilities_without_team_or_author_override(
    combined_sessions, ops_b, foreign_ops, runtime
):
    combined, _ = combined_sessions
    me = combined.get("/api/me")
    assert me.status_code == 200
    assert set(me.json()["capabilities"]) == {"operations", "account_admin"}
    assert me.json()["operations_team_id"] == str(runtime["team_id"])

    # Account administration remains usable alongside Operations in the same session.
    assert combined.get("/api/accounts").status_code == 200
    inactive_id = runtime["users"]["inactive"]
    enabled = combined.patch(
        f"/api/accounts/{inactive_id}/status",
        json={"active": True, "expected_version": 1, "reason": "Synthetic access review"},
    )
    assert enabled.status_code == 200
    assert enabled.json()["active"] is True
    events = combined.get(f"/api/accounts/{inactive_id}/history").json()
    assert events[0]["actor_user_id"] == combined.user_id

    own = create(combined)
    assert own.status_code == 201
    assert own.json()["owner_user_id"] == combined.user_id
    peer_case = create(ops_b).json()
    assert fetch(combined, peer_case["id"]) == peer_case
    changed = patch(combined, peer_case, {"stage": "Approved"})
    assert changed.status_code == 200
    assert changed.json()["owner_user_id"] == ops_b.user_id
    assert history(ops_b, peer_case["id"])[0]["actor_user_id"] == combined.user_id

    # The second capability is not a superuser override for another author's comment.
    comments_url = f"/api/cases/{peer_case['id']}/comments"
    comment = ops_b.post(comments_url, json={"body": "Synthetic colleague note"}).json()
    for change in ({"body": "Unauthorized correction"}, {"withdrawn": True}):
        denied = combined.patch(
            f"{comments_url}/{comment['id']}", json={"expected_version": 1, **change}
        )
        assert (denied.status_code, error_of(denied)["code"]) == (403, "COMMENT_NOT_AUTHOR")
    assert combined.get(comments_url).json()["items"] == [comment]

    # A combined administrator still cannot read or change a foreign team's Cases.
    foreign_case = create(foreign_ops).json()
    visible = combined.get("/api/cases").json()
    assert visible["total"] == 2
    assert {case["id"] for case in visible["items"]} == {own.json()["id"], peer_case["id"]}
    for suffix in ("", "/history", "/comments", "/calculations"):
        denied = combined.get(f"/api/cases/{foreign_case['id']}{suffix}")
        assert (denied.status_code, error_of(denied)["code"]) == (404, "NOT_FOUND")
        assert foreign_case["payment_id"] not in denied.text
    denied = patch(combined, foreign_case, {"subject": "Unauthorized change"})
    assert (denied.status_code, error_of(denied)["code"]) == (404, "NOT_FOUND")
    assert fetch(foreign_ops, foreign_case["id"]) == foreign_case


@pytest.mark.parametrize("removed", ["operations", "account_admin"])
def test_removing_one_capability_updates_independent_sessions_without_granting_the_other(
    combined_sessions, ops_b, runtime, removed
):
    case = create(ops_b).json()
    account_id = runtime["users"]["inactive"]
    for api in combined_sessions:
        assert api.get(f"/api/cases/{case['id']}").status_code == 200
        assert api.get(f"/api/accounts/{account_id}").status_code == 200

    # Follow the documented maintenance lock order while simulating a capability change.
    with runtime["factory"]() as db:
        lock_account_changes(db)
        db.get(User, runtime["users"]["ops-a"], with_for_update=True)
        db.execute(
            delete(UserCapability).where(
                UserCapability.user_id == runtime["users"]["ops-a"],
                UserCapability.capability == removed,
            )
        )
        db.commit()

    remaining = {"operations", "account_admin"} - {removed}
    for index, api in enumerate(combined_sessions):
        me = api.get("/api/me")
        assert me.status_code == 200
        assert set(me.json()["capabilities"]) == remaining
        for path in (
            f"/api/cases/{case['id']}",
            f"/api/cases/{case['id']}/comments",
            f"/api/cases/{case['id']}/calculations",
            "/api/calculation-rules",
        ):
            response = api.get(path)
            assert response.status_code == (403 if removed == "operations" else 200), path
            if removed == "operations":
                assert error_of(response)["code"] == "FORBIDDEN"
        for path in (
            "/api/accounts",
            f"/api/accounts/{account_id}",
            f"/api/accounts/{account_id}/history",
        ):
            response = api.get(path)
            assert response.status_code == (403 if removed == "account_admin" else 200), path
            if removed == "account_admin":
                assert error_of(response)["code"] == "FORBIDDEN"

        case_write = patch(api, case, {"business_reference": f"Synthetic session {index}"})
        # With account_admin retained, these sequential writes enable v1 then disable v2.
        # Without it, both writes are denied before optimistic-version checks.
        account_write = api.patch(
            f"/api/accounts/{account_id}/status",
            json={
                "active": index == 0,
                "expected_version": index + 1,
                "reason": "Synthetic access review",
            },
        )
        if removed == "operations":
            assert (case_write.status_code, error_of(case_write)["code"]) == (403, "FORBIDDEN")
            assert account_write.status_code == 200
            assert fetch(ops_b, case["id"]) == case
        else:
            assert case_write.status_code == 200
            case = case_write.json()
            assert (account_write.status_code, error_of(account_write)["code"]) == (
                403,
                "FORBIDDEN",
            )
