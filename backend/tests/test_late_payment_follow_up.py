"""Phase 3 R31 / A27: delayed-payment follow-up, independent of payroll cutoff risk.

The due date is evidence entered with its source. The threshold is configured by
an account administrator and starts "not configured". Days are Australia/Sydney
calendar days. A missing date in a payment stage is a visible data gap, and
lateness stays in history after payment.
"""

from datetime import UTC, date, datetime
from uuid import uuid4

import pytest
from case_helpers import MINIMAL, create, error_of, fetch, history, patch
from sqlalchemy import text
from test_actual_payment_imports_api import allocate_payment_to_case
from test_cases_migration import _seed_existing_case, database_at
from test_payment_intake import confirm, csv_bytes, ok, preview

from alembic import command
from app.modules.cases import late_payment
from app.modules.cases.models import Case

POLICY = "/api/late-payment-policy"


def _set(runtime, case_id, **values):
    with runtime["factory"]() as db:
        case = db.get(Case, case_id)
        for key, value in values.items():
            setattr(case, key, value)
        db.commit()


def _queue(api, reason="late_payment"):
    body = api.get(f"/api/cases/attention?include=all&kind={reason}").json()
    return {item["case_id"]: item for item in body["items"]}


def configure(admin, days, version=0, reason="Synthetic demonstration threshold"):
    return admin.put(
        POLICY, json={"expected_version": version, "follow_up_after_days": days, "reason": reason}
    )


def test_policy_starts_unconfigured_and_only_admins_change_it(ops_a, admin):
    assert ops_a.get(POLICY).json() == {
        "version": 0,
        "configured": False,
        "follow_up_after_days": None,
        "day_basis": "sydney_calendar_days",
        "decision_reference": None,
        "reason": None,
        "updated_at": None,
        "updated_by": None,
    }
    assert configure(ops_a, 3).status_code == 403
    saved = configure(admin, 3)
    assert saved.status_code == 200, saved.text
    assert (saved.json()["version"], saved.json()["follow_up_after_days"]) == (1, 3)
    stale = configure(admin, 5)
    assert (stale.status_code, error_of(stale)["code"]) == (409, "VERSION_CONFLICT")
    same = configure(admin, 3, version=1)
    assert error_of(same)["code"] == "POLICY_UNCHANGED"
    assert configure(admin, 5, version=1).status_code == 200
    assert [v["follow_up_after_days"] for v in ops_a.get(f"{POLICY}/history").json()] == [3, 5]
    assert configure(admin, 3, version=2, reason="  ").status_code == 422


def test_expected_date_needs_its_source_and_is_audited(ops_a):
    case = create(ops_a, MINIMAL).json()
    alone = patch(ops_a, case, {"expected_payment_date": "2026-10-10"})
    assert (alone.status_code, error_of(alone)["code"]) == (422, "VALIDATION_ERROR")
    saved = patch(
        ops_a,
        case,
        {
            "expected_payment_date": "2026-10-10",
            "expected_payment_date_source": "Synthetic payroll calendar",
        },
    )
    assert saved.status_code == 200, saved.text
    body = saved.json()
    assert (body["expected_payment_date"], body["expected_payment_date_source"]) == (
        "2026-10-10",
        "Synthetic payroll calendar",
    )
    assert history(ops_a, case["id"])[0]["changes"]["expected_payment_date"] == {
        "old": None,
        "new": "2026-10-10",
    }
    without_source = create(ops_a, {**MINIMAL, "expected_payment_date": "2026-10-10"})
    assert without_source.status_code == 422


def test_missing_due_date_is_a_gap_only_where_payment_is_expected(ops_a, runtime):
    requested = create(ops_a, MINIMAL).json()
    processing = create(ops_a, MINIMAL).json()
    _set(runtime, processing["id"], stage="Payroll Processing")
    assert fetch(ops_a, requested["id"])["late_payment"]["state"] == "not_applicable"
    assert fetch(ops_a, processing["id"])["late_payment"]["state"] == "missing_due_date"
    queue = _queue(ops_a)
    assert set(queue) == {processing["id"]}
    reason = next(r for r in queue[processing["id"]]["reasons"] if r["code"] == "late_payment")
    assert "No evidenced expected payment date" in reason["text"]


def test_confirmed_delays_exclude_missing_dates_and_completed_payments(ops_a, admin, runtime):
    configure(admin, 2)
    for subject, stage, due in [
        ("Confirmed delay", "Payroll Processing", date(2026, 10, 3)),
        ("Due date unknown", "Payroll Processing", None),
        ("Already paid", "Paid", date(2026, 10, 3)),
        ("Below threshold", "Payroll Processing", date(2026, 10, 5)),
    ]:
        case = create(ops_a, {**MINIMAL, "subject": subject}).json()
        _set(
            runtime,
            case["id"],
            stage=stage,
            expected_payment_date=due,
            expected_payment_date_source="Payroll" if due else None,
        )
    page = ops_a.get("/api/cases/attention?kind=confirmed_delay&limit=1").json()
    assert page["total"] == page["delayed_payments"] == 1
    assert [item["subject"] for item in page["items"]] == ["Confirmed delay"]
    assert len(_queue(ops_a)) == 2


@pytest.mark.parametrize(
    "due, days, state",
    [
        (date(2026, 10, 3), 2, "late"),  # 4 Sydney days elapsed
        (date(2026, 10, 5), 2, "not_late"),  # exactly the threshold: not yet late
        (date(2026, 10, 4), 2, "late"),
        (date(2026, 10, 9), 0, "not_late"),  # not yet due
    ],
)
def test_processing_payment_becomes_late_after_the_configured_days(
    ops_a, admin, runtime, due, days, state
):
    configure(admin, days)
    case = create(ops_a, MINIMAL).json()
    _set(
        runtime,
        case["id"],
        stage="Payroll Processing",
        expected_payment_date=due,
        expected_payment_date_source="Synthetic HR confirmation",
    )
    result = fetch(ops_a, case["id"])["late_payment"]
    assert result["state"] == state
    assert result["elapsed_days"] == (date(2026, 10, 7) - due).days
    assert (result["follow_up_after_days"], result["policy_version"]) == (days, 1)
    assert (case["id"] in _queue(ops_a)) is (state == "late")
    if state == "late":
        text_ = _queue(ops_a)[case["id"]]["reasons"]
        assert any("Synthetic HR confirmation" in r["text"] for r in text_)


def test_without_a_policy_elapsed_days_show_but_no_follow_up_is_claimed(ops_a, runtime):
    case = create(ops_a, MINIMAL).json()
    _set(
        runtime,
        case["id"],
        stage="Payroll Processing",
        expected_payment_date=date(2026, 9, 1),
        expected_payment_date_source="Synthetic payroll calendar",
    )
    result = fetch(ops_a, case["id"])["late_payment"]
    assert (result["state"], result["elapsed_days"]) == ("not_configured", 36)
    assert case["id"] not in _queue(ops_a)


def test_late_payment_is_independent_of_payroll_cutoff_risk(ops_a, admin, runtime):
    """A27: no payroll cycle (cutoff reminders do not apply) yet follow-up is due."""
    configure(admin, 1)
    case = create(ops_a, MINIMAL).json()
    _set(
        runtime,
        case["id"],
        stage="Payroll Processing",
        expected_payment_date=date(2026, 10, 1),
        expected_payment_date_source="Synthetic payroll calendar",
    )
    assert case["id"] not in _queue(ops_a, "payroll_risk")
    assert case["id"] in _queue(ops_a)


def _paid_case(ops, runtime, case_id, payment_day):
    """Confirm final execution from an actual source and effective allocation."""
    current = fetch(ops, case_id)
    for stage in ("Approved", "Submitted to HR", "Payroll Processing"):
        response = patch(ops, current, {"stage": stage})
        assert response.status_code == 200, response.text
        current = response.json()
    batch = ok(
        preview(
            ops,
            csv_bytes(
                f"late-{case_id},{current['payment_id']},100.00,AUD,{payment_day.isoformat()},final",
                header=(
                    "Transaction ID,Internal Payment ID,Amount,Currency,"
                    "Payment Date,Payment Completion"
                ),
            ),
        )
    )
    recorded = ok(confirm(ops, batch), 200)
    payment_id = recorded["rows"][0]["actual_payment_id"]
    allocate_payment_to_case(ops, payment_id, case_id, "100.00")
    current = fetch(ops, case_id)
    response = ops.post(
        f"/api/cases/{case_id}/payment-completion",
        json={
            "operation_id": str(uuid4()),
            "expected_version": current["version"],
            "evidence_ids": [payment_id],
            "reason": "Confirmed synthetic final execution evidence.",
        },
    )
    assert response.status_code == 200, response.text


def test_paid_lateness_comes_from_the_evidenced_payment_day(ops_a, admin, runtime):
    """Review of 5059506: the time a Case was moved to Paid is not the payment day."""
    configure(admin, 1)
    late, on_time, unevidenced = (create(ops_a, MINIMAL).json() for _ in range(3))
    _paid_case(ops_a, runtime, late["id"], date(2026, 10, 6))
    _paid_case(ops_a, runtime, on_time["id"], date(2026, 9, 30))
    _set(runtime, unevidenced["id"], stage="Paid")  # historical row has no execution evidence
    for case in (late, on_time, unevidenced):
        _set(
            runtime,
            case["id"],
            # Marked Paid long after payment: must not change the result.
            paid_at=datetime(2026, 10, 7, 0, tzinfo=UTC),
            expected_payment_date=date(2026, 10, 1),
            expected_payment_date_source="Synthetic payroll calendar",
        )
    result = fetch(ops_a, late["id"])["late_payment"]
    assert (result["state"], result["elapsed_days"]) == ("paid_late", 5)
    result = fetch(ops_a, on_time["id"])["late_payment"]
    assert (result["state"], result["elapsed_days"]) == ("paid_on_time", -1)
    result = fetch(ops_a, unevidenced["id"])["late_payment"]
    assert (result["state"], result["elapsed_days"]) == ("paid", None)
    assert _queue(ops_a) == {}


@pytest.mark.parametrize(
    "instant, elapsed",
    [
        (datetime(2026, 10, 7, 12, 59, tzinfo=UTC), 6),  # 23:59 on 7 Oct in Sydney
        (datetime(2026, 10, 7, 13, 0, tzinfo=UTC), 7),  # midnight: 8 Oct in Sydney
        (datetime(2027, 4, 4, 13, 59, tzinfo=UTC), 185),  # last minute of the 25-hour day
        (datetime(2027, 4, 4, 14, 0, tzinfo=UTC), 186),
    ],
)
def test_days_are_sydney_calendar_days(instant, elapsed):
    case = Case(
        stage="Payroll Processing",
        expected_payment_date=date(2026, 10, 1),
        expected_payment_date_source="Synthetic",
    )
    result = late_payment.evaluate(case, late_payment.Policy(1, 3), instant)
    assert (result.elapsed_days, result.state) == (elapsed, "late")


def test_migration_adds_nullable_fields_and_guards_downgrade(tmp_path):
    before, after = "0028_payment_intake", "0029_late_payment_follow_up"
    with database_at(tmp_path, before) as (engine, migrate):
        _seed_existing_case(engine)
        migrate(command.upgrade, after)
        with engine.connect() as connection:
            assert connection.execute(
                text("SELECT expected_payment_date, expected_payment_date_source FROM cases")
            ).all() == [(None, None)]
        migrate(command.downgrade, before)
        migrate(command.upgrade, after)
        with engine.begin() as connection:
            connection.execute(
                text(
                    "UPDATE cases SET expected_payment_date = '2026-10-01', "
                    "expected_payment_date_source = 'Synthetic'"
                )
            )
        with pytest.raises(RuntimeError, match="delayed-payment"):
            migrate(command.downgrade, before)
