"""Stage age follows evidenced transitions, never unrelated updates or Case age."""

from datetime import timedelta
from uuid import uuid4

from case_helpers import MINIMAL, create, patch

from app.modules.cases.models import Case
from app.modules.cases.stage_timing import current_stage_times
from app.modules.payroll.models import CasePayrollCycle, PayrollCycle, PayrollSettings


def timing(runtime, case, now=None):
    with runtime["factory"]() as db:
        return current_stage_times(
            db,
            runtime["team_id"],
            {case["id"]: case["stage"]},
            now or runtime["clock"](),
        ).get(case["id"])


def test_age_uses_last_stage_change_and_ignores_edits(ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    initial = timing(runtime, case)
    assert initial is not None and initial["days_in_stage"] == 0
    runtime["clock"].advance(60)
    case = patch(ops_a, case, {"stage": "Approved"}).json()
    entered = timing(runtime, case)
    runtime["clock"].advance(60)
    case = patch(ops_a, case, {"description": "Contact Payroll for the reference."}).json()
    assert timing(runtime, case) == entered
    assert entered is not None and entered["stage_recorded_at"] != initial["stage_recorded_at"]
    later = timing(runtime, case, runtime["clock"]() + timedelta(days=4))
    assert later is not None and later["days_in_stage"] == 4
    row = ops_a.get("/api/cases/attention?include=all").json()["items"][0]
    assert row["stage_recorded_at"] == entered["stage_recorded_at"]


def test_return_to_stage_restarts_age_even_at_same_timestamp(ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    runtime["clock"].advance(60)
    # The last three events share a timestamp; the Case version orders them.
    case = patch(ops_a, case, {"stage": "Approved"}).json()
    case = patch(ops_a, case, {"stage": "Requested", "reason": "Correct the approval."}).json()
    case = patch(ops_a, case, {"stage": "Approved"}).json()
    assert timing(runtime, case) == {
        "stage_recorded_at": "2026-10-07T00:01:00Z",
        "days_in_stage": 0,
    }


def test_missing_or_inconsistent_history_and_future_times_are_unknown(ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    assert timing(runtime, case, runtime["clock"]() - timedelta(seconds=1)) is None
    # A legacy/imported stage without an event must not inherit its creation date.
    with runtime["factory"]() as db:
        record = db.get(Case, case["id"])
        record.stage = "Paid"
        db.commit()
    case["stage"] = "Paid"
    assert timing(runtime, case) is None


def test_stage_days_use_sydney_calendar_and_are_team_scoped(ops_a, foreign_ops, runtime):
    case = create(ops_a, MINIMAL).json()  # 11am Sydney
    next_day = runtime["clock"]() + timedelta(hours=13)  # midnight Sydney
    result = timing(runtime, case, next_day)
    assert result is not None and result["days_in_stage"] == 1
    other = create(foreign_ops, MINIMAL).json()
    assert timing(runtime, other) is None


def test_next_action_is_visible_without_an_urgent_deadline(ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    response = ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "description": "Contact the Payroll team for the missing PS Code.",
            "expected_version": case["version"],
        },
    )
    assert response.status_code == 201, response.text
    row = ops_a.get("/api/cases/attention?include=all").json()["items"][0]
    assert row["next_action"] == "Contact the Payroll team for the missing PS Code."
    assert row["next_action_deadline"] is None
    assert row["owner"] == "ops-a"
    assert row["days_in_stage"] == 0


def test_payroll_cutoff_remains_visible_beside_a_later_action_deadline(ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    now = runtime["clock"]()
    with runtime["factory"]() as db:
        cycle = PayrollCycle(
            id=uuid4(),
            operations_team_id=runtime["team_id"],
            label="October cutoff",
            period_start=now.date(),
            period_end=now.date() + timedelta(days=10),
            cutoff=now + timedelta(hours=3),
            pay_date=now.date() + timedelta(days=7),
            source="Synthetic payroll calendar",
            active=True,
            version=1,
        )
        db.add(cycle)
        db.add(PayrollSettings(operations_team_id=runtime["team_id"], warning_days=3, version=1))
        db.flush()
        db.add(CasePayrollCycle(case_id=case["id"], cycle_id=cycle.id))
        db.commit()
    response = ops_a.post(
        f"/api/cases/{case['id']}/actions",
        json={
            "description": "Ask Payroll to confirm receipt.",
            "expected_version": case["version"],
            "deadline": "2026-10-10",
            "deadline_source": "Agreed follow-up date",
        },
    )
    assert response.status_code == 201, response.text
    row = ops_a.get("/api/cases/attention?include=all").json()["items"][0]
    assert row["payroll_deadline"] == row["deadline"] == "2026-10-07T03:00:00Z"
    assert row["payroll_deadline_label"] == "October cutoff"
    assert row["payroll_deadline_source"] == "Synthetic payroll calendar"
    assert row["deadline_priority"] == "due_today"
    assert row["next_action_deadline"] == "2026-10-10T12:59:00Z"
    with runtime["factory"]() as db:
        settings = db.get(PayrollSettings, runtime["team_id"])
        settings.warning_days = None
        db.commit()
    row = ops_a.get("/api/cases/attention?include=all").json()["items"][0]
    assert row["payroll_deadline"] == "2026-10-07T03:00:00Z"
    assert row["payroll_state"] == "not_configured"
    assert not any(reason["code"] == "payroll_risk" for reason in row["reasons"])
    # Once submitted to Payroll, the submission cutoff no longer applies.
    current = ops_a.get(f"/api/cases/{case['id']}").json()
    for stage in ("Approved", "Submitted to HR", "Payroll Processing"):
        current = patch(ops_a, current, {"stage": stage}).json()
    row = ops_a.get("/api/cases/attention?include=all").json()["items"][0]
    assert row["payroll_deadline"] is None


def test_waiting_summary_and_longest_in_stage_order_cover_every_matching_case(sign_in, runtime):
    # Sessions expire after eight hours, so each simulated day signs in again.
    ops_a = sign_in("ops-a")
    older = create(ops_a, MINIMAL).json()
    runtime["clock"].advance(60)
    older = patch(ops_a, older, {"stage": "Approved"}).json()
    runtime["clock"].advance(5 * 24 * 3600)
    ops_a = sign_in("ops-a")
    newer = create(ops_a, {**MINIMAL, "subject": "Newer request"}).json()
    runtime["clock"].advance(2 * 24 * 3600)
    ops_a = sign_in("ops-a")
    newer = patch(ops_a, newer, {"stage": "Approved"}).json()
    body = ops_a.get("/api/cases/attention?include=all&sort=stage_age&limit=1").json()
    # Paging does not change the order: the longest recorded wait leads.
    assert [item["case_id"] for item in body["items"]] == [older["id"]]
    assert body["items"][0]["days_in_stage"] == 7
    summary = {entry["stage"]: entry for entry in body["bottlenecks"]}
    assert summary["Approved"] == {
        "stage": "Approved",
        "count": 2,
        "longest_days": 7,
        "unrecorded": 0,
    }
    assert "Reconciled" not in summary
    assert summary["Requested"]["count"] == 0 and summary["Requested"]["longest_days"] is None
    # A stage filter narrows the list but not the summary used to choose a stage.
    filtered = ops_a.get("/api/cases/attention?include=all&stage=Requested").json()
    assert filtered["items"] == [] and filtered["bottlenecks"] == body["bottlenecks"]


def test_unknown_stage_start_sorts_last_and_is_counted_as_unrecorded(sign_in, runtime):
    ops_a = sign_in("ops-a")
    known = create(ops_a, MINIMAL).json()
    legacy = create(ops_a, {**MINIMAL, "subject": "Legacy import"}).json()
    with runtime["factory"]() as db:
        db.get(Case, legacy["id"]).stage = "Submitted to HR"
        db.commit()
    runtime["clock"].advance(24 * 3600)
    ops_a = sign_in("ops-a")
    body = ops_a.get("/api/cases/attention?include=all&sort=stage_age").json()
    assert [item["case_id"] for item in body["items"]] == [known["id"], legacy["id"]]
    assert body["items"][1]["days_in_stage"] is None
    summary = {entry["stage"]: entry for entry in body["bottlenecks"]}
    assert summary["Submitted to HR"]["unrecorded"] == 1
    assert summary["Submitted to HR"]["longest_days"] is None


def test_past_expected_dates_are_counted_while_no_delay_threshold_is_set(ops_a, admin, runtime):
    from datetime import date

    case = create(ops_a, MINIMAL).json()
    with runtime["factory"]() as db:
        record = db.get(Case, case["id"])
        record.stage = "Payroll Processing"
        record.expected_payment_date = date(2026, 10, 1)
        record.expected_payment_date_source = "Synthetic payroll calendar"
        db.commit()
    body = ops_a.get("/api/cases/attention?include=all").json()
    assert (body["late_policy_configured"], body["past_expected_unconfigured"]) == (False, 1)
    assert body["delayed_payments"] == 0
    saved = admin.put(
        "/api/late-payment-policy",
        json={"expected_version": 0, "follow_up_after_days": 3, "reason": "Synthetic threshold"},
    )
    assert saved.status_code == 200, saved.text
    body = ops_a.get("/api/cases/attention?include=all").json()
    assert (body["late_policy_configured"], body["past_expected_unconfigured"]) == (True, 0)
    assert body["delayed_payments"] == 1
