"""Read-derived assessment distinguishes a sourced future due date from an exception."""

from datetime import UTC, date, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.modules.cases import attention, late_payment
from app.modules.cases.models import Case
from app.modules.payments import assessment, assessment_refresh, projections, service
from app.security.principal import Principal


def test_future_sourced_payment_date_demotes_missing_payment_findings_without_altering_money(
    monkeypatch,
):
    case = Case(
        id=12,
        version=1,
        stage="Payroll Processing",
        expected_payment_date=date(2026, 11, 30),
        expected_payment_date_source="Approved payroll calendar",
        ps_code="PS-A",
    )
    snapshot = SimpleNamespace(
        stale=False,
        run_version=1,
        comparison=SimpleNamespace(
            kind="missing", variance={"amount": "-10.00", "currency": "AUD"}
        ),
        findings=[
            SimpleNamespace(id=code, blocking=True, state="open", explanation=code)
            for code in ["NO_PAYMENT_MATCH", "AMOUNT_DIFFERENCE"]
        ],
        expected=SimpleNamespace(amount={"amount": "10.00", "currency": "AUD"}),
        actual=SimpleNamespace(
            amount={"amount": "0.00", "currency": "AUD"}, basis="above_ea_supplement"
        ),
    )
    review = SimpleNamespace(snapshot=snapshot, investigation=SimpleNamespace(entries=[]))
    monkeypatch.setattr(
        assessment.governance,
        "evaluate_ps_code",
        lambda *_: {"missing": False, "policy_version": 1},
    )
    monkeypatch.setattr(assessment.governance, "effective_versions", lambda *_: {"review": 1})
    result = assessment.assess(
        case, review, late_payment.Policy(1, 3), datetime(2026, 11, 14, tzinfo=UTC), MagicMock()
    )
    assert result.state == "not_due" and result.next_action is None
    assert (
        result.expected.amount == "10.00"
        and result.actual.amount == "0.00"
        and result.variance.amount == "-10.00"
    )
    assert all(reason.kind == "information" for reason in result.reasons)


def test_nested_refresh_deferral_flushes_once_at_the_outer_boundary(monkeypatch):
    db = MagicMock()
    db.info = {}
    refresh = MagicMock()
    monkeypatch.setattr(assessment_refresh, "_refresh_committed", refresh)
    with assessment_refresh.defer_refresh(db):
        pending = db.info[assessment_refresh.DEFERRED]
        with assessment_refresh.defer_refresh(db):
            assert db.info[assessment_refresh.DEFERRED] is pending
            pending["synthetic-case"] = "synthetic-refresh"
        refresh.assert_not_called()
        db.rollback.assert_not_called()
    refresh.assert_called_once_with(db, {"synthetic-case": "synthetic-refresh"})
    db.rollback.assert_called_once()
    assert not db.info


@pytest.mark.parametrize(
    "case", [None, SimpleNamespace(deprecated_at=datetime(2026, 11, 14, tzinfo=UTC))]
)
def test_refresh_does_not_compare_missing_or_archived_cases(monkeypatch, case):
    db = MagicMock()
    db.scalar.return_value = case
    read = MagicMock()
    monkeypatch.setattr(assessment_refresh, "lock_keys", MagicMock())
    monkeypatch.setattr(service, "get_reconciliation", read)
    assessment_refresh.refresh_case(
        db, Principal(uuid4(), uuid4(), frozenset({"operations"})), 12, datetime.now(UTC)
    )
    read.assert_not_called()
    db.commit.assert_not_called()


def test_refresh_does_not_infer_no_payment_from_a_missing_source_batch(monkeypatch):
    db = MagicMock()
    db.scalar.side_effect = [
        Case(id=12, deprecated_at=None),
        SimpleNamespace(),
        SimpleNamespace(source_import_id=uuid4()),
    ]
    db.get.return_value = None
    monkeypatch.setattr(assessment_refresh, "lock_keys", MagicMock())
    monkeypatch.setattr(
        service, "get_reconciliation", lambda *_args, **_kwargs: SimpleNamespace(snapshot=None)
    )
    monkeypatch.setattr(service, "_calculation_matches_case", lambda *_: True)
    monkeypatch.setattr(projections, "related_payments", lambda *_: [])
    monkeypatch.setattr(projections, "referenced_payments", lambda *_: [])
    create = MagicMock()
    monkeypatch.setattr(service, "create_reconciliation", create)
    assessment_refresh.refresh_case(
        db, Principal(uuid4(), uuid4(), frozenset({"operations"})), 12, datetime.now(UTC)
    )
    create.assert_not_called()
    db.commit.assert_not_called()


def test_updated_order_handles_naive_utc_and_breaks_ties_by_case_id():
    rows = [
        {"_updated": datetime(2026, 11, 14), "case_id": 1},
        {"_updated": datetime(2026, 11, 14, tzinfo=UTC), "case_id": 2},
        {"_updated": datetime(2026, 11, 13), "case_id": 3},
    ]
    assert [row["case_id"] for row in sorted(rows, key=attention._sort_key("updated"))] == [2, 1, 3]
