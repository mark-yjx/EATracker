"""Client feedback: sourced reminders and reasoned acceptance, never reconciliation."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Barrier
from uuid import uuid4

import pytest
from case_helpers import MINIMAL, add_blocker, create, fetch, history, patch
from conftest import Api
from test_actual_payment_imports_api import allocate_payment_to_case, calculated_case, payload
from test_case_handover import _add_user

from app.modules.audit import service as audit
from app.modules.audit.chain import verify_chain


@pytest.fixture
def team_admin(runtime, sign_in):
    _add_user(runtime, "ops-supervisor", ["operations", "case_supervisor"])
    return sign_in("ops-supervisor")


def settings(api, **overrides):
    return api.put(
        "/api/payroll/settings",
        json={
            "expected_version": 0,
            "warning_days": 3,
            "reason": "Approved synthetic calendar",
            **overrides,
        },
    )


def cycle(api, **overrides):
    cycle_id = str(uuid4())
    response = api.put(
        f"/api/payroll/cycles/{cycle_id}",
        json={
            "expected_version": 0,
            "label": "Synthetic fortnight 1",
            "period_start": "2026-10-01",
            "period_end": "2026-10-14",
            "cutoff": "2026-10-10T11:00:00+11:00",
            "pay_date": "2026-10-15",
            "source": "Synthetic calendar v1, not a customer payroll date",
            "active": True,
            "reason": "Demo configuration",
            **overrides,
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def assign(api, case, selected):
    return api.put(
        f"/api/payroll/cases/{case['id']}",
        json={
            "expected_case_version": case["version"],
            "cycle_id": selected,
            "reason": "Confirmed applicable synthetic period",
        },
    )


def comparison(ops, runtime, *, amount="1999.99", coverage="complete", basis="above_ea_supplement"):
    # This legacy source schema has no SOW field. Exercise difference review
    # without an extra uncorroborated Case SOW; identity blocking has its own tests.
    case, calculation = calculated_case(
        ops, runtime, "feedback-rule", case_fields={"business_reference": None}
    )
    source = payload(amount=amount, coverage=coverage)
    source["amount_basis"] = basis
    source["rows"][0]["payment_reference"] = case["payment_id"]
    source["rows"][0]["payment_reference_type"] = "internal_payment_id"
    batch = ops.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": "feedback-source"}, json=source
    )
    assert batch.status_code == 201, batch.text
    if amount is not None:
        allocate_payment_to_case(
            ops, batch.json()["rows"][0]["actual_payment"]["id"], case["id"], amount
        )
    body = {
        "expected_case_version": case["version"],
        "calculation_result_id": calculation["id"],
        "expected_currency": "AUD",
        "source_import_id": batch.json()["id"],
    }
    run = ops.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "feedback-run"},
        json=body,
    )
    assert run.status_code == 201, run.text
    return case, run.json(), source, body


def accept(ops, case, run, **overrides):
    return ops.post(
        f"/api/cases/{case['id']}/reconciliation/investigations",
        json={
            "submission_id": "accept-feedback",
            "expected_version": 0,
            "run_id": run["id"],
            "run_version": run["run_version"],
            "status": "pending_review",
            "note": "Checked and accepted the documented adjustment.",
            "evidence_reference": "Synthetic correspondence FIN-1",
            **overrides,
        },
    )


def review(ops, case):
    response = ops.get(f"/api/cases/{case['id']}/reconciliation")
    assert response.status_code == 200, response.text
    return response.json()


def approve_difference(supervisor, case):
    record = review(supervisor, case)["investigation"]
    entry = record["entries"][-1]
    response = supervisor.post(
        f"/api/cases/{case['id']}/reconciliation/investigations/{entry['id']}/review",
        json={
            "submission_id": str(uuid4()),
            "expected_version": record["version"],
            "decision": "approve",
            "note": "Independently reviewed the synthetic evidence.",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_recipient_picker_excludes_foreign_inactive_and_non_ops(team_admin, ops_a, runtime):
    _add_user(runtime, "foreign-ops", ["operations"], team="Other synthetic team")
    assert ops_a.get("/api/cases/transfer-recipients").status_code == 403
    rows = team_admin.get("/api/cases/transfer-recipients").json()
    assert {row["display_name"] for row in rows} == {"ops-a", "ops-b", "ops-supervisor"}
    assert all(row["active"] for row in rows)
    assert all(set(row) == {"user_id", "display_name", "active"} for row in rows)


def test_payroll_settings_permissions_versions_history_and_team_isolation(
    team_admin, ops_a, sign_in, runtime
):
    assert ops_a.get("/api/payroll/settings").json()["warning_days"] is None
    assert settings(ops_a).status_code == 403
    assert settings(sign_in("admin")).status_code == 403
    result = settings(team_admin, escalation_contact="  Payroll duty desk  ")
    assert result.status_code == 200, result.text
    assert result.json()["version"] == 1
    assert result.json()["escalation_contact"] == "Payroll duty desk"
    assert settings(team_admin).status_code == 409
    assert settings(team_admin, expected_version=1, warning_days=0).json()["warning_days"] == 0
    _add_user(
        runtime, "other-supervisor", ["operations", "case_supervisor"], team="Other synthetic team"
    )
    foreign = sign_in("other-supervisor")
    assert foreign.get("/api/payroll/settings").json()["version"] == 0
    assert foreign.get("/api/payroll/settings").json()["escalation_contact"] is None
    path = f"/api/payroll/history/{runtime['team_id']}"
    rows = ops_a.get(path).json()
    assert len(rows) == 2 and rows[0]["actor_user_id"] == team_admin.user_id
    assert rows[0]["before_values"]["warning_days"] == 3
    assert rows[0]["after_values"]["warning_days"] == 0
    assert rows[0]["after_values"]["escalation_contact"] == "Payroll duty desk"
    assert rows[1]["before_values"]["escalation_contact"] is None
    assert rows[0]["reason"] == "Approved synthetic calendar"
    assert foreign.get(path).json() == []
    cleared = settings(team_admin, expected_version=2, escalation_contact=None)
    assert cleared.status_code == 200 and cleared.json()["escalation_contact"] is None
    assert ops_a.get(path).json()[0]["before_values"]["escalation_contact"] == "Payroll duty desk"
    with runtime["factory"]() as db:
        assert verify_chain(db)[0]


@pytest.mark.parametrize(
    "bad",
    [
        {"warning_days": -1},
        {"warning_days": 366},
        {"warning_days": 1.5},
        {"escalation_contact": " "},
        {"escalation_contact": "x" * 201},
        {"special_deadline": "2026-10-10"},
        {"reason": "   "},
    ],
)
def test_reject_invalid_or_unsourced_configuration(team_admin, bad):
    assert settings(team_admin, **bad).status_code == 422
    assert team_admin.get("/api/payroll/settings").json()["version"] == 0


def test_reminders_use_sydney_calendar_dates_and_preserve_case_state(team_admin, ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    assert ops_a.get(f"/api/payroll/cases/{case['id']}").json()["state"] == "not_configured"
    settings(team_admin)
    selected = cycle(team_admin)
    result = assign(ops_a, case, selected["id"])
    assert result.status_code == 200, result.text
    assert result.json()["reasons"][0]["days_remaining"] == 3
    current = fetch(ops_a, case["id"])
    assert current["version"] == case["version"] + 1
    assert current["stage"] == case["stage"]
    assert current["expected_pay_cycle"] == case["expected_pay_cycle"]
    assert history(ops_a, case["id"])[0]["event_type"] == "case.payroll_cycle_selected"
    assert assign(ops_a, case, None).status_code == 409
    # Sydney is already October 10 at this UTC time (DST); no workday arithmetic.
    runtime["clock"].current = datetime(2026, 10, 9, 13, 0, tzinfo=UTC)
    fresh = Api(runtime["app"], "ops-a")
    risk = fresh.get(f"/api/payroll/cases/{case['id']}").json()
    assert risk["evaluated_on"] == "2026-10-10"
    assert risk["reasons"][0]["state"] == "cutoff_today"
    runtime["clock"].advance(86400)
    fresh = Api(runtime["app"], "ops-a")
    assert (
        fresh.get(f"/api/payroll/cases/{case['id']}").json()["reasons"][0]["state"] == "past_cutoff"
    )


def test_special_deadline_sourced_zero_day_window_and_inactive_cycle(team_admin, ops_a):
    case = create(ops_a, MINIMAL).json()
    settings(
        team_admin,
        warning_days=0,
        special_deadline="2026-10-07T11:00:00+11:00",
        special_label="Year-end exception",
        special_source="Synthetic payroll notice",
    )
    c = cycle(team_admin)
    assert assign(ops_a, case, c["id"]).status_code == 200
    risk = ops_a.get(f"/api/payroll/cases/{case['id']}").json()
    assert [r["code"] for r in risk["reasons"]] == ["special_deadline"]
    assert risk["reasons"][0]["source"] == "Synthetic payroll notice"
    body = {k: v for k, v in c.items() if k not in {"id", "version"}}
    assert (
        team_admin.put(
            f"/api/payroll/cycles/{c['id']}",
            json={**body, "active": False, "expected_version": 1, "reason": "Superseded"},
        ).status_code
        == 200
    )
    assert (
        "risk remains unknown"
        in ops_a.get(f"/api/payroll/cases/{case['id']}").json()["explanation"]
    )
    other = create(ops_a, MINIMAL).json()
    assert assign(ops_a, other, c["id"]).status_code == 422


def test_payroll_foreign_cycle_and_case_rejected(team_admin, ops_a, runtime, sign_in):
    _add_user(
        runtime,
        "foreign-supervisor",
        ["operations", "case_supervisor"],
        team="Other synthetic team",
    )
    foreign = sign_in("foreign-supervisor")
    c = cycle(foreign)
    case = create(ops_a, MINIMAL).json()
    assert assign(ops_a, case, c["id"]).status_code == 422
    assert foreign.get(f"/api/payroll/cases/{case['id']}").status_code == 404
    assert assign(foreign, case, None).status_code == 404
    body = {k: v for k, v in c.items() if k not in {"id", "version"}}
    assert (
        team_admin.put(
            f"/api/payroll/cycles/{c['id']}",
            json={**body, "expected_version": 1, "reason": "Invalid"},
        ).status_code
        == 404
    )


def test_configuration_rolls_back_if_audit_fails(team_admin, runtime, monkeypatch):
    def fail(*args, **kwargs):
        raise RuntimeError("Synthetic audit failure")

    with monkeypatch.context() as context:
        context.setattr(audit, "append_event", fail)
        with pytest.raises(RuntimeError, match="Synthetic"):
            settings(team_admin)
    assert team_admin.get("/api/payroll/settings").json()["version"] == 0


def test_concurrent_settings_allow_one_writer(team_admin, runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("PostgreSQL row-lock check")
    clients = [Api(runtime["app"], "ops-supervisor") for _ in range(2)]
    gate = Barrier(2)

    def write(api):
        gate.wait()
        return settings(api).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(write, clients)) == [200, 409]


def test_acceptance_removes_only_amount_reminder_and_preserves_evidence(
    ops_a, ops_b, runtime, team_admin
):
    case, run, _, _ = comparison(ops_a, runtime)
    before = review(ops_a, case)["snapshot"]
    assert before["comparison"]["variance"]["amount"] == "-0.01"
    assert accept(ops_b, case, run).status_code == 201
    assert review(ops_a, case)["snapshot"]["difference_reviewed"] is False
    approve_difference(team_admin, case)
    after = review(ops_a, case)
    assert after["snapshot"]["difference_reviewed"] is True
    assert after["snapshot"]["comparison"] == before["comparison"]
    assert after["snapshot"]["sources"] == before["sources"]
    assert after["investigation"]["entries"][0]["actor_name"] == "ops-b"
    assert fetch(ops_a, case["id"])["stage"] == case["stage"]
    assert ops_a.get("/api/cases/attention?kind=payment_review").json()["total"] == 0
    # Recording an investigating entry reopens it without deleting acceptance history.
    assert (
        accept(
            ops_a, case, run, submission_id="reopen", expected_version=2, status="investigating"
        ).status_code
        == 201
    )
    assert review(ops_a, case)["snapshot"]["difference_reviewed"] is False
    assert ops_a.get("/api/cases/attention?kind=payment_review").json()["total"] == 1


@pytest.mark.parametrize(
    "option",
    [{"coverage": "partial"}, {"amount": None}, {"amount": "2000.00"}, {"basis": "total_pay"}],
)
def test_unproven_or_equal_difference_cannot_be_accepted(ops_a, runtime, option):
    case, run, _, _ = comparison(ops_a, runtime, **option)
    assert accept(ops_a, case, run).status_code == 422
    assert review(ops_a, case)["investigation"]["entries"] == []


@pytest.mark.parametrize("bad", [{"note": " "}, {"evidence_reference": " "}])
def test_acceptance_requires_reason_and_evidence(ops_a, runtime, bad):
    case, run, _, _ = comparison(ops_a, runtime)
    assert accept(ops_a, case, run, **bad).status_code == 422


@pytest.mark.parametrize(
    "change", ["new_payment_same_time", "new_calculation", "new_run", "source_conflict"]
)
def test_new_evidence_invalidates_old_acceptance(ops_a, runtime, change, team_admin):
    case, run, source, body = comparison(ops_a, runtime)
    assert accept(ops_a, case, run).status_code == 201
    approve_difference(team_admin, case)
    if change == "new_calculation":
        assert (
            ops_a.post(
                f"/api/cases/{case['id']}/calculations", json={"expected_version": case["version"]}
            ).status_code
            == 201
        )
    elif change == "new_run":
        assert (
            ops_a.post(
                f"/api/cases/{case['id']}/reconciliation/runs",
                headers={"Idempotency-Key": "next-run"},
                json=body,
            ).status_code
            == 201
        )
    else:
        if change == "new_payment_same_time":
            source["source_reference"] = "supplementary-delivery"
            source["rows"][0]["external_row_id"] = "extra-payment"
        source["rows"][0]["amount"] = "0.01"
        assert (
            ops_a.post(
                "/api/actual-payment-imports",
                headers={"Idempotency-Key": "new-evidence"},
                json=source,
            ).status_code
            == 201
        )
    result = review(ops_a, case)
    assert result["snapshot"]["difference_reviewed"] is False
    assert result["snapshot"]["stale"] is False
    assert result["snapshot"]["run_version"] > run["run_version"]
    assert len(result["investigation"]["entries"]) == 2
    assert result["assessment"]["state"] in {"needs_action", "pending_verification"}
    assert (
        accept(ops_a, case, run, submission_id="old-run-accept", expected_version=2).status_code
        == 409
    )


def test_attention_counts_all_filtered_cases_before_pagination(ops_a, ops_b, team_admin):
    settings(team_admin)
    c = cycle(team_admin)
    for index in range(12):
        case = create(
            ops_a if index < 11 else ops_b, {**MINIMAL, "subject": f"Attention {index}"}
        ).json()
        if index == 0:
            assign(ops_a, case, c["id"])
    page = ops_a.get("/api/cases/attention?limit=2&offset=2").json()
    assert page["total"] == 12 and len(page["items"]) == 2
    assert page["counts"]["missing_information"] == 12
    assert page["counts"]["payroll_risk"] == 1
    # None of these Cases has reached Payroll, so no payment check is outstanding yet.
    assert page["unknown_payment"] == 0
    assert page["unknown_payroll"] == 11
    assert ops_a.get(f"/api/cases/attention?owner_user_id={ops_b.user_id}").json()["total"] == 1
    assert ops_a.get("/api/cases/attention?q=Attention%2010").json()["total"] == 1
    assert ops_a.get("/api/cases/attention?kind=payroll_risk").json()["total"] == 1


def test_handover_and_action_completion_do_not_reopen_accepted_money(
    ops_a, ops_b, team_admin, runtime
):
    case, run, _, body = comparison(ops_a, runtime)
    assert accept(ops_a, case, run).status_code == 201
    approve_difference(team_admin, case)
    response = ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "expected_version": case["version"],
            "description": "Contact payroll",
            "deadline": "2026-10-07",
            "deadline_source": "Synthetic email",
        },
    )
    assert response.status_code == 201, response.text
    action_id = response.json()["id"]
    current = fetch(ops_a, case["id"])
    moved = team_admin.post(
        f"/api/cases/{case['id']}/transfer",
        json={
            "expected_version": current["version"],
            "new_owner_user_id": ops_b.user_id,
            "reason": "Leave coverage",
        },
    )
    assert moved.status_code == 200
    completed = ops_b.post(
        f"/api/cases/{case['id']}/actions/{action_id}/complete",
        json={
            "expected_version": moved.json()["version"],
            "note": "Response obtained",
        },
    )
    assert completed.status_code == 200, completed.text
    settings(team_admin)
    selected = cycle(team_admin)
    current = fetch(ops_a, case["id"])
    assert assign(ops_a, current, selected["id"]).status_code == 200
    result = review(ops_a, case)
    assert result["snapshot"]["stale"] is False
    assert result["snapshot"]["difference_reviewed"] is True
    counts = ops_a.get("/api/cases/attention").json()["counts"]
    assert counts["payment_review"] == counts["action_due"] == 0
    assert counts["payroll_risk"] == 1
    current = fetch(ops_a, case["id"])
    # A new explicit comparison may use unchanged calculation inputs after handover.
    created = ops_a.post(
        f"/api/cases/{case['id']}/reconciliation/runs",
        headers={"Idempotency-Key": "after-handover"},
        json={**body, "expected_case_version": current["version"]},
    )
    assert created.status_code == 201, created.text
    assert review(ops_a, case)["snapshot"]["difference_reviewed"] is False
    changed = ops_a.patch(
        f"/api/cases/{case['id']}",
        json={
            "expected_version": current["version"],
            "agreed_rate": "301.00",
            "reason": "Correct rate",
        },
    )
    assert changed.status_code == 200, changed.text
    assert review(ops_a, case)["snapshot"]["stale"] is True


def test_conflicting_reference_change_invalidates_affected_acceptance(ops_a, runtime, team_admin):
    case, run, _, _ = comparison(ops_a, runtime)
    assert accept(ops_a, case, run).status_code == 201
    approve_difference(team_admin, case)
    other = payload(row_id="other-row")
    other["source_reference"] = "other-source-delivery"
    other["rows"][0]["payment_reference"] = "UNRELATED-CASE"
    assert (
        ops_a.post(
            "/api/actual-payment-imports", headers={"Idempotency-Key": "unrelated"}, json=other
        ).status_code
        == 201
    )
    assert review(ops_a, case)["snapshot"]["difference_reviewed"] is True
    other["rows"][0]["payment_reference"] = case["payment_id"]
    changed = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": "changed-reference"}, json=other
    )
    assert changed.status_code == 201
    assert changed.json()["rows"][0]["outcome"] == "conflict"
    result = review(ops_a, case)["snapshot"]
    assert result["stale"] is True and result["difference_reviewed"] is False


def test_unchanged_duplicate_import_does_not_invalidate_accepted_difference(
    ops_a, runtime, team_admin
):
    case, run, source, _ = comparison(ops_a, runtime)
    assert accept(ops_a, case, run).status_code == 201
    approve_difference(team_admin, case)
    duplicate = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "same-payment-new-delivery"},
        json=source,
    )
    assert duplicate.status_code == 201, duplicate.text
    assert duplicate.json()["rows"][0]["outcome"] == "duplicate"
    snapshot = review(ops_a, case)["snapshot"]
    assert snapshot["stale"] is False
    assert snapshot["difference_reviewed"] is True


# Review of the 21 Oct client demo: a submission cutoff is noise once payroll has the Case.
def test_cutoff_reminder_stops_once_payroll_has_the_case(team_admin, ops_a):
    settings(team_admin)
    selected = cycle(team_admin)
    submitted = create(ops_a, MINIMAL).json()
    processing = create(ops_a, MINIMAL).json()
    for case in (submitted, processing):
        assert assign(ops_a, case, selected["id"]).status_code == 200
    for stage in ("Approved", "Submitted to HR"):
        for case in (submitted, processing):
            assert patch(ops_a, fetch(ops_a, case["id"]), {"stage": stage}).status_code == 200
    moved = patch(ops_a, fetch(ops_a, processing["id"]), {"stage": "Payroll Processing"})
    assert moved.status_code == 200, moved.text

    still = ops_a.get(f"/api/payroll/cases/{submitted['id']}").json()
    assert still["state"] == "attention"
    done = ops_a.get(f"/api/payroll/cases/{processing['id']}").json()
    assert (done["state"], done["reasons"]) == ("not_applicable", [])
    assert "Payroll Processing" in done["explanation"]

    attention = ops_a.get("/api/cases/attention").json()
    flagged = {
        item["case_id"]
        for item in attention["items"]
        if any(reason["code"] == "payroll_risk" for reason in item["reasons"])
    }
    assert submitted["id"] in flagged
    assert processing["id"] not in flagged
    assert attention["counts"]["payroll_risk"] == 1


# 22 Oct redesign: one workspace list, every matching Case, sorted on the server.
def test_workspace_list_includes_every_case_and_sorts_by_agreed_priority(ops_a):
    full = {
        **MINIMAL,
        "approved_hours": "1",
        "agreed_rate": "1",
        "work_start_date": "2026-10-01",
        "work_end_date": "2026-10-02",
    }
    clean = create(ops_a, full).json()
    missing = create(ops_a, MINIMAL).json()
    due = create(ops_a, full).json()
    blocked = create(ops_a, MINIMAL).json()
    future = create(ops_a, full).json()
    for case, deadline in ((due, "2026-10-07"), (future, "2026-10-20")):
        response = ops_a.post(
            f"/api/cases/{case['id']}/actions",
            json={"description": "Follow up", "deadline": deadline, "deadline_source": "Test plan"},
        )
        assert response.status_code == 201, response.text
    assert add_blocker(ops_a, blocked["id"]).status_code == 201

    def listed(**params):
        response = ops_a.get("/api/cases/attention", params={"limit": 50, **params})
        assert response.status_code == 200, response.text
        return response.json()

    default = listed()
    # Before Payroll has a Case, a missing payment comparison is not an exception:
    # only Cases with a real reason are listed as needing attention.
    assert {item["case_id"] for item in default["items"]} == {
        missing["id"],
        due["id"],
        blocked["id"],
    }

    ranked = listed(include="all", sort="attention")
    order = [item["case_id"] for item in ranked["items"]]
    assert order == [due["id"], blocked["id"], missing["id"], future["id"], clean["id"]]
    assert (ranked["total"], ranked["needs_attention"], ranked["matching_cases"]) == (5, 3, 5)
    blocked_item = next(item for item in ranked["items"] if item["case_id"] == blocked["id"])
    assert [r["code"] for r in blocked_item["reasons"]] == ["blocked", "missing_information"]
    by_id = {item["case_id"]: item for item in ranked["items"]}
    assert by_id[due["id"]]["next_action_due_state"] == "due_today"
    assert by_id[due["id"]]["deadline"] == "2026-10-07T12:59:00Z"
    assert by_id[future["id"]]["next_action_due_state"] == "due"
    assert by_id[clean["id"]]["deadline"] is None
    assert by_id[clean["id"]]["reasons"] == []
    assert by_id[clean["id"]]["payment_assessment"]["state"] == "not_due"
    assert by_id[clean["id"]]["updated_at"].endswith("Z")

    nearest = [item["case_id"] for item in listed(include="all", sort="deadline")["items"]]
    assert nearest[:2] == [due["id"], future["id"]]
    assert set(nearest[2:]) == {blocked["id"], missing["id"], clean["id"]}

    only_missing = listed(include="all", sort="attention", kind="missing_information")
    assert [item["case_id"] for item in only_missing["items"]] == [blocked["id"], missing["id"]]

    assert patch(ops_a, fetch(ops_a, clean["id"]), {"stage": "Approved"}).status_code == 200
    staged = [item["case_id"] for item in listed(include="all", sort="stage")["items"]]
    assert staged[-1] == clean["id"]

    assert ops_a.get("/api/cases/attention", params={"sort": "owner"}).status_code == 422
    assert ops_a.get("/api/cases/attention", params={"include": "none"}).status_code == 422
