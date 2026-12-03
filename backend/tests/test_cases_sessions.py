"""Case endpoints behind the real authentication runtime.

These tests sign in through /api/auth/login and use the session cookie and
CSRF proof exactly as a browser would. They cover the integration points with
EA-19: session state, CSRF, capabilities, team scope, UUID identities
and the single transaction shared by authentication, the case and its audit.
"""

from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import UUID, uuid4

import pytest
from case_helpers import (
    VALID,
    add_blocker,
    create,
    edit_blocker,
    error_of,
    fetch,
    history,
    new_key,
    patch,
)
from conftest import csrf_headers
from sqlalchemy import delete, event, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.modules.accounts.access import AccountReader
from app.modules.accounts.models import User, UserCapability
from app.modules.audit.models import AuditEvent
from app.modules.auth.adapters.postgres_session_store import PostgresSessionStore
from app.modules.cases.models import Case, CaseBlocker, IdempotencyKey


@pytest.fixture
def case(ops_a):
    return create(ops_a, VALID).json()


def _every_case_request(case_id: int = 1, blocker_id: int = 1):
    """One request per case endpoint, as (method, url, json)."""
    return [
        ("POST", "/api/cases", VALID),
        ("GET", "/api/cases", None),
        ("GET", f"/api/cases/{case_id}", None),
        ("PATCH", f"/api/cases/{case_id}", {"expected_version": 1, "ps_code": "PS1"}),
        ("GET", f"/api/cases/{case_id}/history", None),
        ("POST", f"/api/cases/{case_id}/blockers", {"description": "Waiting"}),
        ("PATCH", f"/api/cases/{case_id}/blockers/{blocker_id}", {"resolved": True}),
    ]


def _send(api, method, url, json):
    headers = {"Idempotency-Key": new_key()} if (method, url) == ("POST", "/api/cases") else {}
    if method == "GET":
        return api.get(url)
    return api.client.request(
        method, url, json=json, headers={**csrf_headers(api.client), **headers}
    )


# ---------------- unauthenticated and invalid sessions ----------------


def test_every_case_endpoint_requires_a_session(client, ops_a, case, count_rows):
    add_blocker(ops_a, case["id"])
    for method, url, json in _every_case_request(case["id"]):
        response = client.request(
            method,
            url,
            json=json,
            headers={"Origin": "http://testserver", "Idempotency-Key": new_key()},
        )
        assert response.status_code == 401, (method, url)
        assert error_of(response)["code"] == "UNAUTHENTICATED"
        assert "payment_id" not in response.text
    assert (count_rows(Case), count_rows(AuditEvent)) == (1, 2)


def test_forged_session_cookie_is_rejected(client, case):
    client.cookies.set("donut-dev-session", "forged")
    assert client.get("/api/cases").status_code == 401
    assert client.get(f"/api/cases/{case['id']}").status_code == 401


def test_idle_expired_session_cannot_read_or_write(ops_a, case, runtime, count_rows):
    runtime["clock"].advance(1800)
    assert ops_a.get("/api/cases").status_code == 401
    assert create(ops_a).status_code == 401
    assert patch(ops_a, case, {"ps_code": "PS1"}).status_code == 401
    assert (count_rows(Case), count_rows(AuditEvent)) == (1, 1)


def test_logged_out_session_cannot_be_reused(ops_a, case, count_rows):
    token = ops_a.client.cookies["donut-dev-session"]
    headers = csrf_headers(ops_a.client)
    assert ops_a.post("/api/auth/logout").status_code == 204
    ops_a.client.cookies.set("donut-dev-session", token)
    assert ops_a.get(f"/api/cases/{case['id']}").status_code == 401
    response = ops_a.client.post(
        "/api/cases", json=VALID, headers={**headers, "Idempotency-Key": new_key()}
    )
    assert response.status_code == 401
    assert count_rows(Case) == 1


def test_disabled_account_loses_case_access_immediately(ops_a, case, runtime, count_rows):
    with runtime["factory"]() as db:
        db.execute(update(User).where(User.id == runtime["users"]["ops-a"]).values(active=False))
        db.commit()
    assert ops_a.get("/api/cases").status_code == 401
    assert create(ops_a).status_code == 401
    assert add_blocker(ops_a, case["id"]).status_code == 401
    assert (count_rows(Case), count_rows(CaseBlocker)) == (1, 0)


def test_removed_operations_capability_is_checked_on_every_request(ops_a, case, runtime):
    with runtime["factory"]() as db:
        db.execute(
            delete(UserCapability).where(UserCapability.user_id == runtime["users"]["ops-a"])
        )
        db.commit()
    response = ops_a.get(f"/api/cases/{case['id']}")
    assert response.status_code == 403
    assert error_of(response)["code"] == "FORBIDDEN"
    assert patch(ops_a, case, {"ps_code": "PS1"}).status_code == 403


# ---------------- CSRF and origin ----------------


def test_writes_require_the_csrf_proof(ops_a, case, count_rows):
    blocker = add_blocker(ops_a, case["id"]).json()
    before = fetch(ops_a, case["id"])
    for method, url, json in _every_case_request(case["id"], blocker["id"]):
        if method == "GET":
            continue
        response = ops_a.client.request(
            method,
            url,
            json=json,
            headers={"Origin": "http://testserver", "Idempotency-Key": new_key()},
        )
        assert response.status_code == 403, (method, url)
        assert error_of(response)["code"] == "CSRF_FAILED"
    assert fetch(ops_a, case["id"]) == before
    assert (count_rows(Case), count_rows(IdempotencyKey)) == (1, 1)


def test_csrf_proof_must_belong_to_the_current_session(ops_a, ops_b, case):
    headers = {
        "Origin": "http://testserver",
        "X-CSRF-Token": ops_b.client.cookies["donut-dev-csrf"],
        "Idempotency-Key": new_key(),
    }
    assert ops_a.client.post("/api/cases", json=VALID, headers=headers).status_code == 403
    headers["X-CSRF-Token"] = "not-a-real-proof"
    assert ops_a.client.post("/api/cases", json=VALID, headers=headers).status_code == 403


@pytest.mark.parametrize("origin", [None, "http://evil.example", "null"])
def test_writes_require_an_allowed_origin(ops_a, case, count_rows, origin):
    headers = {
        "X-CSRF-Token": ops_a.client.cookies["donut-dev-csrf"],
        "Idempotency-Key": new_key(),
    }
    if origin:
        headers["Origin"] = origin
    response = ops_a.client.post("/api/cases", json=VALID, headers=headers)
    assert response.status_code == 403
    assert error_of(response)["code"] == "ORIGIN_DENIED"
    assert count_rows(Case) == 1


def test_reads_need_only_the_session_cookie(ops_a, case):
    assert ops_a.client.get("/api/cases").status_code == 200
    assert ops_a.client.get(f"/api/cases/{case['id']}/history").status_code == 200


# ---------------- capabilities and team scope ----------------


def test_account_admin_has_no_case_access(ops_a, admin, case, count_rows):
    blocker = add_blocker(ops_a, case["id"]).json()
    before = fetch(ops_a, case["id"])
    for method, url, json in _every_case_request(case["id"], blocker["id"]):
        response = _send(admin, method, url, json)
        assert response.status_code == 403, (method, url)
        assert error_of(response)["code"] == "FORBIDDEN"
        assert "payment_id" not in response.text
    assert fetch(ops_a, case["id"]) == before
    assert count_rows(Case) == 1


def test_colleagues_share_cases_and_ownership_is_unchanged(ops_a, ops_b, case):
    assert fetch(ops_b, case["id"]) == case
    updated = patch(ops_b, case, {"stage": "Approved"}).json()
    assert updated["owner_user_id"] == ops_a.user_id
    assert history(ops_a, case["id"])[0]["actor_user_id"] == ops_b.user_id


def test_other_team_gets_404_for_every_case_endpoint(ops_a, foreign_ops, case, count_rows):
    blocker = add_blocker(ops_a, case["id"]).json()
    before = fetch(ops_a, case["id"])
    for method, url, json in _every_case_request(case["id"], blocker["id"]):
        if url == "/api/cases":
            continue
        response = _send(foreign_ops, method, url, json)
        assert response.status_code == 404, (method, url)
        assert error_of(response)["code"] == "NOT_FOUND"
        assert case["payment_id"] not in response.text
    assert fetch(ops_a, case["id"]) == before
    assert count_rows(CaseBlocker) == 1


def test_lists_and_counts_are_scoped_to_the_callers_team(ops_a, foreign_ops, case):
    theirs = create(foreign_ops, {**VALID, "subject": "Another team's case"}).json()
    assert theirs["payment_id"] != case["payment_id"]

    mine = ops_a.get("/api/cases").json()
    assert (mine["total"], [c["id"] for c in mine["items"]]) == (1, [case["id"]])
    other = foreign_ops.get("/api/cases").json()
    assert (other["total"], [c["id"] for c in other["items"]]) == (1, [theirs["id"]])
    # Filtering by an owner from another team reveals nothing.
    hidden = foreign_ops.get(f"/api/cases?owner_user_id={ops_a.user_id}").json()
    assert (hidden["total"], hidden["items"]) == (0, [])


# ---------------- UUID identities ----------------


def test_identity_fields_are_uuids_from_the_accounts_tables(ops_a, ops_b, case, runtime):
    me = ops_a.get("/api/me").json()
    assert case["owner_user_id"] == case["created_by_user_id"] == me["user"]["id"]
    assert UUID(case["owner_user_id"]) == runtime["users"]["ops-a"]
    assert case["owner_display_name"] == me["user"]["display_name"]

    blocker = add_blocker(ops_b, case["id"]).json()
    assert UUID(blocker["created_by_user_id"]) == runtime["users"]["ops-b"]
    assert UUID(history(ops_a, case["id"])[0]["actor_user_id"]) == runtime["users"]["ops-b"]

    with runtime["factory"]() as db:
        row = db.get(Case, case["id"])
        assert row.operations_team_id == runtime["team_id"]
        assert row.owner_user_id == runtime["users"]["ops-a"]


def test_owner_filter_takes_a_uuid(ops_a, ops_b, case):
    theirs = create(ops_b, {**VALID, "subject": "Owned by ops-b"}).json()

    def owned_by(user_id):
        return {c["id"] for c in ops_a.get(f"/api/cases?owner_user_id={user_id}").json()["items"]}

    assert owned_by(ops_a.user_id) == {case["id"]}
    assert owned_by(ops_b.user_id) == {theirs["id"]}
    assert owned_by(uuid4()) == set()
    response = ops_a.get("/api/cases?owner_user_id=1")
    assert response.status_code == 422
    assert error_of(response)["fields"] == {"query.owner_user_id": "Enter a valid identifier."}


def test_client_supplied_identity_cannot_change_the_actor(ops_a, runtime):
    response = ops_a.post(
        "/api/cases",
        json=VALID,
        headers={
            "Idempotency-Key": new_key(),
            "X-User-ID": str(runtime["users"]["ops-b"]),
            "X-Operations-Team-ID": str(uuid4()),
            "X-Role": "account_admin",
        },
    )
    assert response.status_code == 201
    assert response.json()["owner_user_id"] == ops_a.user_id
    with runtime["factory"]() as db:
        assert db.get(Case, response.json()["id"]).operations_team_id == runtime["team_id"]


# ---------------- one transaction for authentication, case and audit ----------------


def test_commit_failure_persists_nothing_and_returns_503(ops_a, count_rows, monkeypatch):
    def fail_commit(_self):
        raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))

    key = new_key()
    monkeypatch.setattr(Session, "commit", fail_commit)
    response = create(ops_a, key=key)
    monkeypatch.undo()
    assert response.status_code == 503
    assert error_of(response)["code"] == "SERVICE_UNAVAILABLE"
    assert "database unavailable" not in response.text
    assert (count_rows(Case), count_rows(IdempotencyKey), count_rows(AuditEvent)) == (0, 0, 0)
    # Retrying the same submission afterwards creates exactly one case.
    assert create(ops_a, key=key).status_code == 201
    assert (count_rows(Case), count_rows(AuditEvent)) == (1, 1)


def test_commit_failure_on_update_keeps_case_and_history_unchanged(
    ops_a, case, count_rows, monkeypatch
):
    def fail_commit(_self):
        raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))

    monkeypatch.setattr(Session, "commit", fail_commit)
    assert patch(ops_a, case, {"stage": "Approved"}).status_code == 503
    assert add_blocker(ops_a, case["id"]).status_code == 503
    monkeypatch.undo()
    assert fetch(ops_a, case["id"]) == case
    assert (count_rows(AuditEvent), count_rows(CaseBlocker)) == (1, 0)


def _fail_name_lookup(_self, _user_ids):
    raise OperationalError("SELECT", None, RuntimeError("database unavailable"))


def test_failure_while_preparing_the_create_response_saves_nothing(ops_a, count_rows, monkeypatch):
    """The response is built before the only commit, so a 503 never hides a saved case."""
    key = new_key()
    monkeypatch.setattr(AccountReader, "display_names", _fail_name_lookup)
    response = create(ops_a, key=key)
    monkeypatch.undo()
    assert response.status_code == 503
    assert error_of(response)["code"] == "SERVICE_UNAVAILABLE"
    assert (count_rows(Case), count_rows(IdempotencyKey), count_rows(AuditEvent)) == (0, 0, 0)
    # The same submission then creates the case, rather than replaying a hidden one.
    assert create(ops_a, key=key).status_code == 201
    assert (count_rows(Case), count_rows(AuditEvent)) == (1, 1)


def test_failure_while_preparing_the_update_response_saves_nothing(
    ops_a, case, count_rows, monkeypatch
):
    monkeypatch.setattr(AccountReader, "display_names", _fail_name_lookup)
    response = patch(ops_a, case, {"stage": "Approved"})
    monkeypatch.undo()
    assert response.status_code == 503
    assert fetch(ops_a, case["id"]) == case  # still Requested, still version 1
    assert count_rows(AuditEvent) == 1
    # Retrying with the version the client still holds succeeds: no false conflict.
    retry = patch(ops_a, case, {"stage": "Approved"})
    assert retry.status_code == 200
    assert (retry.json()["stage"], retry.json()["version"]) == ("Approved", case["version"] + 1)
    assert count_rows(AuditEvent) == 2


def test_failure_while_preparing_the_replay_response_keeps_the_key_usable(
    ops_a, count_rows, monkeypatch
):
    key = new_key()
    original = create(ops_a, key=key).json()
    monkeypatch.setattr(AccountReader, "display_names", _fail_name_lookup)
    assert create(ops_a, key=key).status_code == 503
    monkeypatch.undo()
    replay = create(ops_a, key=key)
    assert (replay.status_code, replay.json()) == (200, original)
    assert (count_rows(Case), count_rows(AuditEvent)) == (1, 1)


def test_every_case_write_commits_exactly_once(ops_a, case, monkeypatch):
    commits = []
    real_commit = Session.commit

    def counting_commit(self):
        commits.append(1)
        return real_commit(self)

    def commits_during(send) -> int:
        commits.clear()
        monkeypatch.setattr(Session, "commit", counting_commit)
        try:
            response = send()
        finally:
            monkeypatch.undo()
        assert response.status_code in (200, 201), response.text
        return len(commits)

    key = new_key()
    assert commits_during(lambda: create(ops_a, key=key)) == 1
    assert commits_during(lambda: create(ops_a, key=key)) == 1  # idempotent replay
    assert commits_during(lambda: patch(ops_a, case, {"stage": "Approved"})) == 1
    assert commits_during(lambda: add_blocker(ops_a, case["id"])) == 1
    current = fetch(ops_a, case["id"])
    blocker_id = current["open_blockers"][0]["id"]
    assert (
        commits_during(
            lambda: edit_blocker(
                ops_a,
                case["id"],
                blocker_id,
                {
                    "resolved": True,
                    "expected_version": current["version"],
                },
            )
        )
        == 1
    )


def test_failure_of_a_later_commit_cannot_follow_a_saved_change(
    ops_a, case, count_rows, monkeypatch
):
    """If only the first commit worked, the write must still report what was saved."""
    calls = []
    real_commit = Session.commit

    def commit_once_then_fail(self):
        calls.append(1)
        if len(calls) > 1:
            raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))
        return real_commit(self)

    monkeypatch.setattr(Session, "commit", commit_once_then_fail)
    response = patch(ops_a, case, {"stage": "Approved"})
    monkeypatch.undo()
    assert response.status_code == 200
    assert fetch(ops_a, case["id"]) == response.json()
    assert count_rows(AuditEvent) == 2


def test_committed_case_write_counts_as_session_activity(ops_a, runtime):
    runtime["clock"].advance(1700)
    case = create(ops_a).json()  # the write and the activity update commit together
    runtime["clock"].advance(1700)
    assert ops_a.get("/api/me").status_code == 200  # idle window restarted at the write
    assert patch(ops_a, case, {"ps_code": "PS1"}).status_code == 200


def test_rejected_case_write_does_not_extend_the_session(ops_a, case, runtime):
    runtime["clock"].advance(1700)
    response = patch(ops_a, case, {"stage": "Paid"})
    assert response.status_code == 409  # rolled back: explicit financial action required
    assert response.json()["error"]["code"] == "FINANCIAL_ACTION_REQUIRED"
    runtime["clock"].advance(100)
    assert ops_a.get("/api/me").status_code == 401


def test_case_reads_do_not_extend_the_session(ops_a, case, runtime):
    runtime["clock"].advance(1700)
    assert ops_a.get("/api/cases").status_code == 200
    runtime["clock"].advance(100)
    assert ops_a.get("/api/cases").status_code == 401


def test_two_sessions_of_one_user_work_independently(ops_a, sign_in, case):
    second = sign_in("ops-a")
    assert fetch(second, case["id"]) == case
    assert ops_a.post("/api/auth/logout").status_code == 204
    assert patch(second, case, {"ps_code": "PS1"}).status_code == 200


def test_deactivation_winning_race_blocks_case_creation(ops_a, runtime, count_rows):
    """The account lock taken by authentication is held until the case commits."""
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL row locking")
    headers = {**csrf_headers(ops_a.client), "Idempotency-Key": new_key()}
    account_query_started = Event()

    def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
        if "FROM users" in statement and "FOR UPDATE" in statement:
            account_query_started.set()

    with runtime["factory"]() as owner:
        user = owner.get(User, runtime["users"]["ops-a"], with_for_update=True)
        user.active = False
        owner.flush()
        PostgresSessionStore(owner).revoke_for_user(user.id, runtime["clock"]())
        event.listen(runtime["engine"], "before_cursor_execute", observe)
        try:
            with ThreadPoolExecutor(max_workers=1) as executor:
                future = executor.submit(
                    ops_a.client.post, "/api/cases", json=VALID, headers=headers
                )
                try:
                    assert account_query_started.wait(5), "Request did not reach the account lock"
                finally:
                    owner.commit()
                assert future.result(timeout=5).status_code == 401
        finally:
            event.remove(runtime["engine"], "before_cursor_execute", observe)
    assert (count_rows(Case), count_rows(AuditEvent)) == (0, 0)
