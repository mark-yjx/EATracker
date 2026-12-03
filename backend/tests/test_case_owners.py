"""Owner filters must not depend on a result page or expose another team's users."""

from case_helpers import create

from app.modules.accounts.models import User


def test_owner_options_are_team_scoped_include_inactive_and_deduplicate(
    ops_a, ops_b, foreign_ops, runtime
):
    create(ops_a)
    create(ops_a)
    create(ops_b)
    create(foreign_ops)
    with runtime["factory"]() as db:
        db.get(User, runtime["users"]["ops-b"]).active = False
        db.commit()
    response = ops_a.get("/api/cases/owners")
    assert response.status_code == 200
    assert response.json() == [
        {"user_id": ops_a.user_id, "display_name": "ops-a", "active": True},
        {"user_id": ops_b.user_id, "display_name": "ops-b", "active": False},
    ]
    assert len(foreign_ops.get("/api/cases/owners").json()) == 1


def test_owner_options_require_operations_access(client, admin, ops_a):
    assert client.get("/api/cases/owners").status_code == 401
    assert admin.get("/api/cases/owners").status_code == 403
    assert ops_a.get("/api/cases/owners").json() == []
