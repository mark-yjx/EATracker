"""EA-26 workspace summary counts and filter semantics."""

from case_helpers import VALID, add_blocker, create, patch


def test_summary_counts_all_stages_and_blocked_cases(ops_a, ops_b):
    requested = create(ops_a, {**VALID, "subject": "Needle alpha"}).json()
    approved_blocked = create(ops_b, {**VALID, "subject": "Needle beta"}).json()
    approved_clear = create(ops_a, {**VALID, "subject": "Other case"}).json()

    approved_blocked = patch(ops_a, approved_blocked, {"stage": "Approved"}).json()
    approved_clear = patch(ops_b, approved_clear, {"stage": "Approved"}).json()
    add_blocker(ops_a, approved_blocked["id"], "Waiting for payroll")

    response = ops_a.get("/api/cases/summary")

    assert response.status_code == 200
    assert response.json() == {
        "total": 3,
        "stage_counts": {
            "Requested": 1,
            "Approved": 2,
            "Submitted to HR": 0,
            "Payroll Processing": 0,
            "Paid": 0,
            "Reconciled": 0,
        },
        "blocked_count": 1,
    }
    # The endpoint counts the shared Operations team, not only the caller's ownership.
    assert requested["owner_user_id"] != approved_blocked["owner_user_id"]
    assert approved_clear["owner_user_id"] != approved_blocked["owner_user_id"]


def test_summary_facets_follow_search_owner_and_other_filters(ops_a, ops_b):
    requested = create(ops_a, {**VALID, "subject": "Needle requested"}).json()
    approved_blocked = create(ops_b, {**VALID, "subject": "Needle blocked"}).json()
    approved_clear = create(ops_b, {**VALID, "subject": "Needle clear"}).json()
    create(ops_a, {**VALID, "subject": "Unrelated"})

    approved_blocked = patch(ops_a, approved_blocked, {"stage": "Approved"}).json()
    approved_clear = patch(ops_b, approved_clear, {"stage": "Approved"}).json()
    add_blocker(ops_a, approved_blocked["id"])

    response = ops_a.get(
        f"/api/cases/summary?q=needle&owner_user_id={ops_b.user_id}&stage=Approved&blocked=false"
    )

    assert response.status_code == 200
    assert response.json() == {
        "total": 1,
        # Stage is a facet: omit the selected stage but retain search, owner and blocked filters.
        "stage_counts": {
            "Requested": 0,
            "Approved": 1,
            "Submitted to HR": 0,
            "Payroll Processing": 0,
            "Paid": 0,
            "Reconciled": 0,
        },
        # Blocked is a facet: retain stage/search/owner, but omit blocked=false.
        "blocked_count": 1,
    }
    assert requested["owner_user_id"] == ops_a.user_id
    assert approved_clear["owner_user_id"] == ops_b.user_id


def test_summary_is_scoped_to_authenticated_operations_team(ops_a, foreign_ops):
    create(ops_a)
    assert foreign_ops.get("/api/cases/summary").json()["total"] == 0


def test_summary_requires_operations_capability(client, admin):
    assert client.get("/api/cases/summary").status_code == 401
    assert admin.get("/api/cases/summary").status_code == 403


def test_summary_rejects_invalid_filters(ops_a):
    for query in ("?stage=Nope", "?owner_user_id=7", "?blocked=perhaps"):
        response = ops_a.get(f"/api/cases/summary{query}")
        assert response.status_code == 422, query
        assert response.json()["error"]["code"] == "VALIDATION_ERROR"
