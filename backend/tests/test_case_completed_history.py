"""EA-57: completed-Case history filtered by the date a Case was paid.

`paid_at` is the instant final-payment evidence was last confirmed; an explicit
Supervisor invalidation clears its current projection. Source execution day is
kept separately in `actual_paid_on`. This existing Supervisor history query filters
the confirmation timestamp using inclusive Australia/Sydney calendar dates.
"""

from datetime import UTC, datetime

import pytest
from case_helpers import MINIMAL, create, error_of, fetch
from test_case_handover import _add_user
from test_phase3_lifecycle_repairs import action, setup_financial

from app.modules.cases.models import Case


@pytest.fixture
def supervisor(runtime, sign_in):
    _add_user(runtime, "history-supervisor", ["operations", "case_supervisor"])
    return sign_in("history-supervisor")


def _set(runtime, case_id, **values):
    with runtime["factory"]() as db:
        case = db.get(Case, case_id)
        for key, value in values.items():
            setattr(case, key, value)
        db.commit()


def _completed(api, **params):
    response = api.get("/api/cases/completed", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_paid_at_follows_evidenced_confirmation_and_supervisor_invalidation(
    ops_a, supervisor, runtime
):
    case, payment_id, _, _ = setup_financial(ops_a, runtime)
    assert case["stage"] == "Payroll Processing" and case["paid_at"] is None
    runtime["clock"].current = datetime(2026, 10, 7, 0, 10, tzinfo=UTC)
    confirmed = action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id])
    assert confirmed.status_code == 200, confirmed.text
    assert fetch(ops_a, case["id"])["paid_at"] == "2026-10-07T00:10:00Z"
    assert fetch(ops_a, case["id"])["actual_paid_on"] == "2026-10-05"

    runtime["clock"].current = datetime(2026, 10, 7, 0, 20, tzinfo=UTC)
    corrected = action(supervisor, case["id"], "reconciliation-reopen", payment_invalidated=True)
    assert corrected.status_code == 200, corrected.text
    current = fetch(ops_a, case["id"])
    assert current["stage"] == "Payroll Processing" and current["paid_at"] is None

    runtime["clock"].current = datetime(2026, 10, 7, 0, 30, tzinfo=UTC)
    confirmed = action(ops_a, case["id"], "payment-completion", evidence_ids=[payment_id])
    assert confirmed.status_code == 200, confirmed.text
    assert fetch(ops_a, case["id"])["paid_at"] == "2026-10-07T00:30:00Z"
    assert fetch(ops_a, case["id"])["actual_paid_on"] == "2026-10-05"


def test_only_supervisors_query_completed_history(ops_a):
    response = ops_a.get("/api/cases/completed")
    assert (response.status_code, error_of(response)["code"]) == (403, "FORBIDDEN")


def test_completed_history_lists_paid_and_reconciled_cases_only(ops_a, supervisor, runtime):
    paid, reconciled, open_case, unknown, deprecated = (
        create(ops_a, MINIMAL).json() for _ in range(5)
    )
    _set(runtime, paid["id"], stage="Paid", paid_at=datetime(2026, 10, 5, 3, tzinfo=UTC))
    _set(
        runtime,
        reconciled["id"],
        stage="Reconciled",
        paid_at=datetime(2026, 10, 6, 3, tzinfo=UTC),
    )
    _set(runtime, unknown["id"], stage="Paid")  # paid date not recorded
    _set(
        runtime,
        deprecated["id"],
        stage="Paid",
        paid_at=datetime(2026, 10, 6, 4, tzinfo=UTC),
        deprecated_at=datetime(2026, 10, 7, tzinfo=UTC),
        deprecated_by_user_id=runtime["users"]["ops-a"],
    )

    body = _completed(supervisor)
    # Newest paid first, unknown paid dates last; open and deprecated Cases never.
    assert [item["id"] for item in body["items"]] == [reconciled["id"], paid["id"], unknown["id"]]
    assert (body["total"], body["date_field"], body["timezone"]) == (
        3,
        "paid_at",
        "Australia/Sydney",
    )
    assert open_case["id"] not in {item["id"] for item in body["items"]}

    dated = _completed(supervisor, paid_from="2026-10-01", paid_to="2026-10-31")
    assert [item["id"] for item in dated["items"]] == [reconciled["id"], paid["id"]]
    paged = _completed(supervisor, limit=1, offset=1)
    assert ([item["id"] for item in paged["items"]], paged["total"]) == ([paid["id"]], 3)


@pytest.mark.parametrize(
    "paid_at, day",
    [
        # 7 October 2026 is AEDT (UTC+11).
        (datetime(2026, 10, 6, 13, 0, tzinfo=UTC), "2026-10-07"),
        (datetime(2026, 10, 7, 12, 59, 59, tzinfo=UTC), "2026-10-07"),
        (datetime(2026, 10, 7, 13, 0, tzinfo=UTC), "2026-10-08"),
        # Daylight saving ends on 4 April 2027: that Sydney day lasts 25 hours.
        (datetime(2027, 4, 3, 13, 0, tzinfo=UTC), "2027-04-04"),
        (datetime(2027, 4, 4, 13, 59, 59, tzinfo=UTC), "2027-04-04"),
        (datetime(2027, 4, 4, 14, 0, tzinfo=UTC), "2027-04-05"),
    ],
)
def test_dates_are_inclusive_sydney_calendar_days(ops_a, supervisor, runtime, paid_at, day):
    case = create(ops_a, MINIMAL).json()
    _set(runtime, case["id"], stage="Paid", paid_at=paid_at)
    found = _completed(supervisor, paid_from=day, paid_to=day)
    assert [item["id"] for item in found["items"]] == [case["id"]]


def test_an_inverted_range_is_rejected(supervisor):
    response = supervisor.get(
        "/api/cases/completed", params={"paid_from": "2026-10-08", "paid_to": "2026-10-07"}
    )
    assert (response.status_code, error_of(response)["code"]) == (422, "VALIDATION_ERROR")
    assert "paid_to" in str(error_of(response))


@pytest.mark.parametrize("filters", [{"paid_from": "0001-01-01"}, {"paid_to": "9999-12-31"}])
def test_unrepresentable_date_boundaries_are_validation_errors(supervisor, filters):
    response = supervisor.get("/api/cases/completed", params=filters)
    assert response.status_code == 422
