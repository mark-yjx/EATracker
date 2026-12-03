"""EA-12 - case comments with retained versions.

The tests sign in through /api/auth/login and use the session cookie and CSRF
proof, as the case tests do. Test names start with the acceptance criterion
they cover.
"""

import pytest
from case_helpers import VALID, create, error_of, fetch, history
from conftest import csrf_headers
from sqlalchemy import delete, update
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.modules.accounts.access import AccountReader
from app.modules.accounts.models import User
from app.modules.comments import service
from app.modules.comments.models import CaseComment, CaseCommentVersion
from app.modules.comments.schemas import MAX_BODY_LENGTH


@pytest.fixture
def case(ops_a):
    return create(ops_a, VALID).json()


def url(case, comment=None, suffix=""):
    base = f"/api/cases/{case['id']}/comments"
    return base + (f"/{comment['id']}" if comment else "") + suffix


def add(api, case, body="Timesheet received from HR", **extra):
    return api.post(url(case), json={"body": body, **extra})


def change(api, case, comment, body):
    """PATCH a comment using the version the caller last saw."""
    return api.patch(url(case, comment), json={"expected_version": comment["version"], **body})


def listed(api, case):
    return api.get(url(case)).json()["items"]


def versions(api, case, comment):
    return api.get(url(case, comment, "/versions")).json()


@pytest.fixture
def comment(ops_a, case):
    return add(ops_a, case).json()


# AC1 - Add a comment
def test_ac1_colleagues_see_text_author_and_server_time(ops_a, ops_b, case, runtime):
    r = add(ops_b, case, "  Chased Salaries today  ")
    assert r.status_code == 201
    created = r.json()
    assert created["body"] == "Chased Salaries today"
    assert (created["author_user_id"], created["author_display_name"]) == (ops_b.user_id, "ops-b")
    assert created["created_at"] == created["updated_at"] == "2026-10-07T00:00:00Z"
    assert (created["version"], created["is_edited"], created["is_withdrawn"]) == (1, False, False)
    assert (created["replaces_comment_id"], created["replaced_by_comment_id"]) == (None, None)

    page = ops_a.get(url(case)).json()
    assert page["items"] == [created]
    assert (page["total"], page["limit"], page["offset"]) == (1, 100, 0)


def test_ac1_comments_are_listed_oldest_first_with_paging(ops_a, ops_b, case, runtime):
    first = add(ops_a, case, "first").json()
    runtime["clock"].advance(60)
    second = add(ops_b, case, "second").json()
    assert [c["id"] for c in listed(ops_a, case)] == [first["id"], second["id"]]
    page = ops_a.get(url(case), params={"limit": 1, "offset": 1}).json()
    assert ([c["body"] for c in page["items"]], page["total"]) == (["second"], 2)
    assert ops_a.get(url(case), params={"limit": 0}).status_code == 422


@pytest.mark.parametrize("body", ["", "   ", "\n\t "])
def test_ac1_empty_comment_is_rejected(ops_a, case, count_rows, body):
    r = add(ops_a, case, body)
    assert r.status_code == 422
    assert "body.body" in error_of(r)["fields"]
    assert count_rows(CaseComment) == 0


def test_ac1_missing_too_long_or_non_text_body_is_rejected(ops_a, case, count_rows):
    assert ops_a.post(url(case), json={}).status_code == 422
    assert add(ops_a, case, "x" * (MAX_BODY_LENGTH + 1)).status_code == 422
    assert add(ops_a, case, 123).status_code == 422
    assert add(ops_a, case, "bell\x07 character").status_code == 422
    assert add(ops_a, case, "x" * MAX_BODY_LENGTH).status_code == 201
    assert count_rows(CaseComment) == 1


def test_ac1_markup_is_stored_and_returned_as_plain_text(ops_a, case):
    text = '<script>alert("x")</script> <b>bold</b> & line one\nline two'
    r = add(ops_a, case, text)
    assert r.status_code == 201
    assert r.headers["content-type"] == "application/json"
    assert r.headers["x-content-type-options"] == "nosniff"
    # Returned exactly as typed, as a JSON string: nothing is interpreted or removed.
    assert r.json()["body"] == text
    assert listed(ops_a, case)[0]["body"] == text


def test_ac1_validation_errors_do_not_echo_the_submitted_text(ops_a, case):
    r = add(ops_a, case, "secret\x00value")
    assert r.status_code == 422
    assert "secret" not in r.text


def test_ac1_client_cannot_supply_author_or_time(ops_a, case, count_rows):
    for field, value in (
        ("author_user_id", "00000000-0000-4000-8000-000000000001"),
        ("created_at", "2020-01-01T00:00:00Z"),
        ("version", 7),
    ):
        r = add(ops_a, case, "note", **{field: value})
        assert r.status_code == 422, field
    assert count_rows(CaseComment) == 0


def test_ac1_a_comment_does_not_change_the_case_or_its_history(ops_a, case):
    before = history(ops_a, case["id"])
    add(ops_a, case)
    assert fetch(ops_a, case["id"]) == case  # same version, same updated_at
    assert history(ops_a, case["id"]) == before


def test_ac1_comment_on_a_missing_case_returns_404(ops_a, count_rows):
    r = ops_a.post("/api/cases/9999/comments", json={"body": "note"})
    assert (r.status_code, error_of(r)["code"]) == (404, "NOT_FOUND")
    assert ops_a.get("/api/cases/9999/comments").status_code == 404
    assert count_rows(CaseComment) == 0


# AC2 - Correct or withdraw an own comment
def test_ac2_author_correction_adds_a_version_and_keeps_the_earlier_text(
    ops_a, ops_b, case, comment, runtime
):
    runtime["clock"].advance(300)
    r = change(ops_a, case, comment, {"body": "Timesheet received from Salaries"})
    assert r.status_code == 200
    edited = r.json()
    assert (edited["body"], edited["version"]) == ("Timesheet received from Salaries", 2)
    assert (edited["is_edited"], edited["is_withdrawn"]) == (True, False)
    assert edited["created_at"] == comment["created_at"]
    assert edited["updated_at"] == "2026-10-07T00:05:00Z"
    assert listed(ops_b, case) == [edited]

    # Any colleague of the team can read the retained versions.
    assert versions(ops_b, case, comment) == [
        {
            "version": 1,
            "kind": "created",
            "body": "Timesheet received from HR",
            "actor_user_id": ops_a.user_id,
            "actor_display_name": "ops-a",
            "occurred_at": "2026-10-07T00:00:00Z",
        },
        {
            "version": 2,
            "kind": "edited",
            "body": "Timesheet received from Salaries",
            "actor_user_id": ops_a.user_id,
            "actor_display_name": "ops-a",
            "occurred_at": "2026-10-07T00:05:00Z",
        },
    ]


def test_ac2_withdrawal_records_a_marker_and_hides_the_text(ops_a, ops_b, case, comment, runtime):
    runtime["clock"].advance(60)
    r = change(ops_a, case, comment, {"withdrawn": True})
    assert r.status_code == 200
    withdrawn = r.json()
    assert (withdrawn["body"], withdrawn["is_withdrawn"], withdrawn["version"]) == (None, True, 2)
    assert withdrawn["withdrawn_at"] == "2026-10-07T00:01:00Z"
    assert withdrawn["is_edited"] is False
    # The comment stays in place for colleagues, without its text.
    assert listed(ops_b, case) == [withdrawn]

    marker = versions(ops_b, case, comment)
    assert [(v["version"], v["kind"], v["body"]) for v in marker] == [
        (1, "created", "Timesheet received from HR"),
        (2, "withdrawn", None),
    ]
    assert (marker[1]["actor_user_id"], marker[1]["occurred_at"]) == (
        ops_a.user_id,
        "2026-10-07T00:01:00Z",
    )


def test_ac2_a_withdrawn_comment_cannot_be_edited_or_withdrawn_again(
    ops_a, case, comment, count_rows
):
    withdrawn = change(ops_a, case, comment, {"withdrawn": True}).json()
    for body in ({"body": "changed my mind"}, {"withdrawn": True}):
        r = change(ops_a, case, withdrawn, body)
        assert (r.status_code, error_of(r)["code"]) == (409, "COMMENT_WITHDRAWN")
    assert listed(ops_a, case) == [withdrawn]
    assert count_rows(CaseCommentVersion) == 2


def test_ac2_a_replacement_is_a_new_comment_linked_to_the_withdrawn_one(
    ops_a, ops_b, case, comment
):
    change(ops_a, case, comment, {"withdrawn": True})
    r = add(ops_a, case, "Corrected: received from Salaries", replaces_comment_id=comment["id"])
    assert r.status_code == 201
    replacement = r.json()
    assert replacement["id"] != comment["id"]
    assert (replacement["replaces_comment_id"], replacement["version"]) == (comment["id"], 1)

    old, new = listed(ops_b, case)
    assert (old["is_withdrawn"], old["replaced_by_comment_id"]) == (True, replacement["id"])
    assert new == replacement
    # The withdrawn comment keeps its own history.
    assert [v["kind"] for v in versions(ops_b, case, comment)] == ["created", "withdrawn"]
    assert [v["kind"] for v in versions(ops_b, case, replacement)] == ["created"]


def test_ac2_only_the_authors_own_withdrawn_comment_can_be_replaced_once(
    ops_a, ops_b, case, comment, count_rows
):
    live = add(ops_a, case, replaces_comment_id=comment["id"])
    assert (live.status_code, error_of(live)["code"]) == (409, "COMMENT_NOT_WITHDRAWN")
    change(ops_a, case, comment, {"withdrawn": True})

    other = add(ops_b, case, replaces_comment_id=comment["id"])
    assert (other.status_code, error_of(other)["code"]) == (403, "COMMENT_NOT_AUTHOR")
    missing = add(ops_a, case, replaces_comment_id=9999)
    assert missing.status_code == 422
    assert "body.replaces_comment_id" in error_of(missing)["fields"]

    assert add(ops_a, case, replaces_comment_id=comment["id"]).status_code == 201
    twice = add(ops_a, case, replaces_comment_id=comment["id"])
    assert (twice.status_code, error_of(twice)["code"]) == (409, "COMMENT_ALREADY_REPLACED")
    assert count_rows(CaseComment) == 2


def test_ac2_a_comment_of_another_case_cannot_be_replaced_or_reached(ops_a, case, comment):
    other_case = create(ops_a, VALID).json()
    change(ops_a, case, comment, {"withdrawn": True})
    r = add(ops_a, other_case, replaces_comment_id=comment["id"])
    assert r.status_code == 422
    assert ops_a.get(url(other_case, comment, "/versions")).status_code == 404
    assert change(ops_a, other_case, comment, {"body": "x"}).status_code == 404


def test_ac2_change_must_be_one_real_edit_or_a_withdrawal(ops_a, case, comment, count_rows):
    same = change(ops_a, case, comment, {"body": comment["body"]})
    assert (same.status_code, error_of(same)["code"]) == (400, "NO_CHANGES")
    nothing = change(ops_a, case, comment, {})
    assert (nothing.status_code, error_of(nothing)["code"]) == (400, "NO_CHANGES")
    assert change(ops_a, case, comment, {"withdrawn": False}).status_code == 422
    assert change(ops_a, case, comment, {"body": "both", "withdrawn": True}).status_code == 422
    assert change(ops_a, case, comment, {"body": "  "}).status_code == 422
    assert listed(ops_a, case) == [comment]
    assert count_rows(CaseCommentVersion) == 1


# AC3 - Protect other authors and history
def test_ac3_another_colleague_cannot_edit_or_withdraw_the_comment(
    ops_a, ops_b, case, comment, count_rows
):
    for body in ({"body": "rewritten by someone else"}, {"withdrawn": True}):
        r = change(ops_b, case, comment, body)
        assert (r.status_code, error_of(r)["code"]) == (403, "COMMENT_NOT_AUTHOR")
    # The author check comes before the version check, so a stale version changes nothing.
    stale = ops_b.patch(url(case, comment), json={"expected_version": 99, "body": "x"})
    assert error_of(stale)["code"] == "COMMENT_NOT_AUTHOR"
    assert listed(ops_a, case) == [comment]
    assert count_rows(CaseCommentVersion) == 1


def test_ac3_comments_and_versions_have_no_replace_or_delete_api(ops_a, case, comment):
    assert ops_a.put(url(case, comment), json={"body": "x"}).status_code == 405
    assert ops_a.delete(url(case, comment)).status_code == 405
    for method in (ops_a.post, ops_a.put, ops_a.patch, ops_a.delete):
        assert method(url(case, comment, "/versions")).status_code == 405
    assert ops_a.delete(url(case)).status_code == 405
    assert ops_a.patch(url(case, comment, "/versions/1"), json={"body": "x"}).status_code == 404
    assert listed(ops_a, case) == [comment]


def test_ac3_database_rejects_editing_or_deleting_comment_versions(runtime, comment, count_rows):
    for statement in (
        update(CaseCommentVersion).values(body="tampered"),
        delete(CaseCommentVersion),
    ):
        with runtime["factory"]() as db:
            with pytest.raises(DBAPIError):
                db.execute(statement)
            db.rollback()
    with runtime["factory"]() as db:
        assert db.scalars(CaseCommentVersion.__table__.select()).all()
    assert count_rows(CaseCommentVersion) == 1


def test_ac3_client_cannot_change_author_or_version_fields(ops_a, case, comment):
    for field, value in (("author_user_id", ops_a.user_id), ("version", 5), ("withdrawn_at", None)):
        r = change(ops_a, case, comment, {"body": "edit", field: value})
        assert r.status_code == 422, field
    assert listed(ops_a, case) == [comment]


# AC4 - Handle conflicts and access
def test_ac4_stale_version_is_rejected_and_returns_the_current_comment(
    ops_a, sign_in, case, comment, count_rows
):
    second_tab = sign_in("ops-a")  # the author's other session
    winner = change(second_tab, case, comment, {"body": "newer text"}).json()

    stale = change(ops_a, case, comment, {"body": "older draft"})  # still sends version 1
    assert stale.status_code == 409
    assert error_of(stale)["code"] == "COMMENT_VERSION_CONFLICT"
    assert error_of(stale)["current"] == winner  # the UI can show the latest version
    assert stale.json()["request_id"]
    stale_withdrawal = change(ops_a, case, comment, {"withdrawn": True})
    assert error_of(stale_withdrawal)["code"] == "COMMENT_VERSION_CONFLICT"
    assert listed(ops_a, case) == [winner]  # nothing replaced
    assert count_rows(CaseCommentVersion) == 2

    # After reviewing the latest version, the author can resubmit.
    assert change(ops_a, case, winner, {"body": "older draft"}).status_code == 200


def test_ac4_expected_version_is_required(ops_a, case, comment):
    r = ops_a.patch(url(case, comment), json={"body": "no version"})
    assert r.status_code == 422
    assert "body.expected_version" in error_of(r)["fields"]
    assert listed(ops_a, case) == [comment]


def test_ac4_true_race_between_read_and_write_is_caught(ops_a, case, comment, runtime, monkeypatch):
    """A change committed after our read but before our write is not overwritten."""
    real_get = service._get_comment

    def get_then_lose_the_race(db, principal, case_id, comment_id):
        loaded = real_get(db, principal, case_id, comment_id)
        with runtime["factory"]() as other:
            row = other.get(CaseComment, comment_id)
            row.body = "committed by the other session"
            other.commit()
        return loaded

    if runtime["engine"].dialect.name == "sqlite":
        pytest.skip("Requires PostgreSQL: SQLite allows only one writer at a time")
    monkeypatch.setattr(service, "_get_comment", get_then_lose_the_race)
    r = change(ops_a, case, comment, {"body": "late draft"})
    monkeypatch.undo()
    assert (r.status_code, error_of(r)["code"]) == (409, "COMMENT_VERSION_CONFLICT")
    assert error_of(r)["current"]["body"] == "committed by the other session"
    assert listed(ops_a, case)[0]["body"] == "committed by the other session"


def test_ac4_every_comment_endpoint_requires_a_session(client, ops_a, case, comment, count_rows):
    headers = {"Origin": "http://testserver"}
    calls = (
        ("GET", url(case), None),
        ("POST", url(case), {"body": "x"}),
        ("PATCH", url(case, comment), {"expected_version": 1, "body": "x"}),
        ("GET", url(case, comment, "/versions"), None),
    )
    for method, path, body in calls:
        r = client.request(method, path, json=body, headers=headers)
        assert (r.status_code, error_of(r)["code"]) == (401, "UNAUTHENTICATED"), path
        assert "Timesheet" not in r.text
    assert listed(ops_a, case) == [comment]
    assert count_rows(CaseCommentVersion) == 1


def test_ac4_logged_out_or_expired_session_cannot_change_a_comment(
    ops_a, sign_in, case, comment, runtime, count_rows
):
    other = sign_in("ops-a")
    token = other.client.cookies["donut-dev-session"]
    headers = csrf_headers(other.client)
    assert other.post("/api/auth/logout").status_code == 204
    other.client.cookies.set("donut-dev-session", token)
    replayed = other.client.patch(
        url(case, comment), json={"expected_version": 1, "body": "after sign-out"}, headers=headers
    )
    assert (replayed.status_code, error_of(replayed)["code"]) == (401, "UNAUTHENTICATED")

    idle = sign_in("ops-a")
    runtime["clock"].advance(1800)
    assert change(idle, case, comment, {"withdrawn": True}).status_code == 401
    assert add(idle, case, "after expiry").status_code == 401
    fresh = sign_in("ops-a")
    assert listed(fresh, case) == [comment]
    assert (count_rows(CaseComment), count_rows(CaseCommentVersion)) == (1, 1)


def test_ac4_disabled_account_cannot_comment(ops_a, ops_b, case, comment, runtime, count_rows):
    with runtime["factory"]() as db:
        db.get(User, runtime["users"]["ops-b"]).active = False
        db.commit()
    assert add(ops_b, case, "after deactivation").status_code == 401
    assert ops_b.get(url(case)).status_code == 401
    assert count_rows(CaseComment) == 1


def test_ac4_writes_require_origin_and_csrf_proof(ops_a, case, comment, count_rows):
    no_csrf = ops_a.client.post(
        url(case), json={"body": "x"}, headers={"Origin": "http://testserver"}
    )
    assert (no_csrf.status_code, error_of(no_csrf)["code"]) == (403, "CSRF_FAILED")
    bad_origin = ops_a.post(url(case), json={"body": "x"}, headers={"Origin": "http://evil.test"})
    assert (bad_origin.status_code, error_of(bad_origin)["code"]) == (403, "ORIGIN_DENIED")
    patched = ops_a.client.patch(
        url(case, comment),
        json={"expected_version": 1, "withdrawn": True},
        headers={"Origin": "http://testserver"},
    )
    assert patched.status_code == 403
    assert listed(ops_a, case) == [comment]
    assert count_rows(CaseComment) == 1


def test_ac4_account_admin_has_no_comment_access(admin, case, comment):
    for r in (
        admin.get(url(case)),
        add(admin, case),
        change(admin, case, comment, {"body": "x"}),
        admin.get(url(case, comment, "/versions")),
    ):
        assert (r.status_code, error_of(r)["code"]) == (403, "FORBIDDEN")
        assert "Timesheet" not in r.text


def test_ac4_other_team_gets_404_for_every_comment_endpoint(
    foreign_ops, ops_a, case, comment, count_rows
):
    for r in (
        foreign_ops.get(url(case)),
        add(foreign_ops, case),
        change(foreign_ops, case, comment, {"body": "x"}),
        foreign_ops.get(url(case, comment, "/versions")),
    ):
        assert (r.status_code, error_of(r)["code"]) == (404, "NOT_FOUND")
        assert "Timesheet" not in r.text
    assert listed(ops_a, case) == [comment]
    assert count_rows(CaseComment) == 1


# One transaction and one commit per write, as for cases
def _fail_name_lookup(_self, _user_ids):
    raise OperationalError("SELECT", None, RuntimeError("database unavailable"))


def test_failure_while_preparing_the_response_saves_nothing(
    ops_a, case, comment, count_rows, monkeypatch
):
    monkeypatch.setattr(AccountReader, "display_names", _fail_name_lookup)
    created = add(ops_a, case, "second")
    edited = change(ops_a, case, comment, {"body": "edit"})
    withdrawn = change(ops_a, case, comment, {"withdrawn": True})
    monkeypatch.undo()
    for r in (created, edited, withdrawn):
        assert (r.status_code, error_of(r)["code"]) == (503, "SERVICE_UNAVAILABLE")
        assert "database unavailable" not in r.text
    assert listed(ops_a, case) == [comment]
    assert (count_rows(CaseComment), count_rows(CaseCommentVersion)) == (1, 1)
    # Retrying with the version the client still holds succeeds: no false conflict.
    assert change(ops_a, case, comment, {"body": "edit"}).status_code == 200


def test_commit_failure_saves_neither_the_comment_nor_its_version(
    ops_a, case, comment, count_rows, monkeypatch
):
    def fail_commit(_self):
        raise OperationalError("COMMIT", None, RuntimeError("database unavailable"))

    monkeypatch.setattr(Session, "commit", fail_commit)
    assert add(ops_a, case, "second").status_code == 503
    assert change(ops_a, case, comment, {"body": "edit"}).status_code == 503
    monkeypatch.undo()
    assert listed(ops_a, case) == [comment]
    assert (count_rows(CaseComment), count_rows(CaseCommentVersion)) == (1, 1)


def test_every_comment_write_commits_exactly_once(ops_a, case, comment, monkeypatch):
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

    assert commits_during(lambda: add(ops_a, case, "second")) == 1
    assert commits_during(lambda: change(ops_a, case, comment, {"body": "edit"})) == 1
    current = listed(ops_a, case)[0]
    assert commits_during(lambda: change(ops_a, case, current, {"withdrawn": True})) == 1
    assert commits_during(lambda: add(ops_a, case, "again", replaces_comment_id=comment["id"])) == 1


# Reactions - a light response to a comment, kept apart from the comment's versions
def react(api, case, comment, reaction="+1", remove=False):
    path = url(case, comment, f"/reactions/{reaction.replace('+', '%2B')}")
    return api.delete(path) if remove else api.put(path)


def test_reactions_are_given_once_per_person_and_shown_to_colleagues(ops_a, ops_b, case, comment):
    assert react(ops_a, case, comment).status_code == 200
    again = react(ops_a, case, comment)
    assert again.status_code == 200
    assert again.json()["reactions"] == [{"reaction": "+1", "count": 1, "reacted": True}]
    react(ops_b, case, comment)
    react(ops_b, case, comment, "eyes")
    seen_by_a = listed(ops_a, case)[0]["reactions"]
    assert seen_by_a == [
        {"reaction": "+1", "count": 2, "reacted": True},
        {"reaction": "eyes", "count": 1, "reacted": False},
    ]
    assert listed(ops_b, case)[0]["reactions"][1] == {
        "reaction": "eyes",
        "count": 1,
        "reacted": True,
    }


def test_a_reaction_can_be_taken_back_and_taking_it_back_twice_changes_nothing(
    ops_a, case, comment
):
    react(ops_a, case, comment, "heart")
    for _ in range(2):
        r = react(ops_a, case, comment, "heart", remove=True)
        assert (r.status_code, r.json()["reactions"]) == (200, [])
    assert listed(ops_a, case)[0]["reactions"] == []


def test_reactions_do_not_change_the_comment_or_the_case(ops_a, case, comment):
    before = fetch(ops_a, case["id"])
    react(ops_a, case, comment, "rocket")
    current = listed(ops_a, case)[0]
    assert (current["version"], current["is_edited"]) == (comment["version"], False)
    assert len(versions(ops_a, case, comment)) == 1
    assert fetch(ops_a, case["id"]) == before  # same version, same updated_at


def test_unknown_reactions_are_rejected(ops_a, case, comment, count_rows):
    from app.modules.comments.models import CaseCommentReaction

    for reaction in ("thumbsup", "%F0%9F%91%8D", "+1;drop"):
        assert ops_a.put(url(case, comment, f"/reactions/{reaction}")).status_code == 422
    assert count_rows(CaseCommentReaction) == 0


def test_a_withdrawn_comment_cannot_receive_reactions_and_shows_none(ops_a, ops_b, case, comment):
    react(ops_b, case, comment, "eyes")
    change(ops_a, case, comment, {"withdrawn": True})
    r = react(ops_b, case, comment, "+1")
    assert (r.status_code, error_of(r)["code"]) == (409, "COMMENT_WITHDRAWN")
    assert listed(ops_a, case)[0]["reactions"] == []


def test_reactions_follow_team_access_and_write_protection(
    foreign_ops, ops_a, case, comment, count_rows
):
    from app.modules.comments.models import CaseCommentReaction

    r = react(foreign_ops, case, comment)
    assert (r.status_code, error_of(r)["code"]) == (404, "NOT_FOUND")
    no_csrf = ops_a.client.put(
        url(case, comment, "/reactions/eyes"), headers={"Origin": "http://testserver"}
    )
    assert (no_csrf.status_code, error_of(no_csrf)["code"]) == (403, "CSRF_FAILED")
    assert count_rows(CaseCommentReaction) == 0


def test_every_reaction_write_commits_exactly_once(ops_a, case, comment, monkeypatch):
    commits = []
    real_commit = Session.commit

    def counting_commit(self):
        commits.append(1)
        return real_commit(self)

    monkeypatch.setattr(Session, "commit", counting_commit)
    assert react(ops_a, case, comment, "laugh").status_code == 200
    assert react(ops_a, case, comment, "laugh", remove=True).status_code == 200
    monkeypatch.undo()
    assert len(commits) == 2


def test_reaction_integrity_failure_is_not_reported_as_success(
    ops_a, case, comment, count_rows, monkeypatch
):
    from app.modules.comments.models import CaseCommentReaction

    original_flush = Session.flush

    def fail_reaction_flush(self, *args, **kwargs):
        if any(isinstance(item, CaseCommentReaction) for item in self.new):
            raise IntegrityError("INSERT", None, RuntimeError("constraint failure"))
        return original_flush(self, *args, **kwargs)

    monkeypatch.setattr(Session, "flush", fail_reaction_flush)
    response = react(ops_a, case, comment, "heart")
    monkeypatch.undo()
    assert (response.status_code, error_of(response)["code"]) == (503, "SERVICE_UNAVAILABLE")
    assert count_rows(CaseCommentReaction) == 0
    assert react(ops_a, case, comment, "heart").status_code == 200


def test_reaction_response_failure_rolls_back_the_insert(
    ops_a, case, comment, count_rows, monkeypatch
):
    from app.modules.comments.models import CaseCommentReaction

    monkeypatch.setattr(AccountReader, "display_names", _fail_name_lookup)
    response = react(ops_a, case, comment, "heart")
    monkeypatch.undo()
    assert response.status_code == 503
    assert count_rows(CaseCommentReaction) == 0


def test_reaction_insert_race_returns_the_existing_reaction(ops_a, case, comment, monkeypatch):
    from app.modules.comments import queries

    assert react(ops_a, case, comment, "heart").status_code == 200
    original_lookup = queries.get_reaction
    reads = 0

    def initially_missing(*args, **kwargs):
        nonlocal reads
        reads += 1
        return None if reads == 1 else original_lookup(*args, **kwargs)

    # The pre-insert read misses a row, but the database's unique constraint sees it.
    monkeypatch.setattr(queries, "get_reaction", initially_missing)
    response = react(ops_a, case, comment, "heart")
    assert response.status_code == 200
    assert response.json()["reactions"] == [{"reaction": "heart", "count": 1, "reacted": True}]
