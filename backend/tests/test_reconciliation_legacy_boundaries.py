"""Retained reconciliation adapter: exact amounts, idempotence and transaction failure paths."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.core.errors import ApiError
from app.modules.payments import service
from app.security.principal import Principal


@pytest.fixture
def legacy(monkeypatch):
    db = Mock()
    db.get_bind.return_value.dialect.name = "postgresql"
    db.scalar.side_effect = [None, None, 0]
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    case = SimpleNamespace(id=12, version=3)
    calculation = SimpleNamespace(
        id=4,
        case_id=12,
        case_version=3,
        calculation_version=2,
        rule_version="EA-v1",
        above_ea=Decimal("100.00"),
    )
    payment = SimpleNamespace(id=uuid4(), amount="100.00", currency="AUD", first_import_id=uuid4())
    db.get.return_value = calculation
    db.scalars.side_effect = [[payment], ["complete"]]
    get_case = Mock(return_value=case)
    monkeypatch.setattr(service.case_queries, "get_case", get_case)
    audit = Mock()
    monkeypatch.setattr(service, "append_event", audit)
    monkeypatch.setattr(service, "_reconciliation_out", lambda _db, row: row)
    payload = SimpleNamespace(
        expected_case_version=3,
        calculation_result_id=4,
        actual_payment_ids=[payment.id],
        coverage_status="complete",
        expected_basis="above_ea",
        expected_currency="AUD",
        match_status="matched",
        aggregation_method="single",
        reason="Reviewed evidence",
        model_dump=Mock(return_value={"synthetic": "command"}),
    )
    return SimpleNamespace(
        db=db,
        principal=principal,
        case=case,
        calculation=calculation,
        payment=payment,
        get_case=get_case,
        audit=audit,
        payload=payload,
    )


def execute(ctx, **options):
    return service._legacy_create_reconciliation(
        ctx.db,
        ctx.principal,
        12,
        ctx.payload,
        idempotency_key=options.get("key", "operation-1"),
        now=options.get("now", datetime(2026, 11, 13, tzinfo=UTC)),
    )


def test_retained_single_payment_calculates_exact_variance_and_commits_audit_once(legacy):
    result = execute(legacy)
    assert (result.expected_amount, result.actual_amount, result.variance, result.run_version) == (
        "100.00",
        "100.00",
        "0.00",
        1,
    )
    legacy.audit.assert_called_once()
    assert legacy.audit.call_args.kwargs["after_values"]["actual_payment_ids"] == str(
        legacy.payment.id
    )
    legacy.db.commit.assert_called_once()
    legacy.db.rollback.assert_not_called()


def test_retained_sum_preserves_decimal_precision(legacy):
    other = SimpleNamespace(id=uuid4(), amount="0.02", currency="AUD", first_import_id=uuid4())
    legacy.payment.amount = "0.01"
    legacy.calculation.above_ea = Decimal("0.03")
    legacy.payload.actual_payment_ids.append(other.id)
    legacy.payload.aggregation_method = "sum"
    legacy.db.scalars.side_effect = [[legacy.payment, other], ["complete"]]
    result = execute(legacy)
    assert (result.actual_amount, result.variance) == ("0.03", "0.00")


@pytest.mark.parametrize("key", [" ", "x" * 101])
def test_retained_adapter_rejects_invalid_operation_key_before_writing(legacy, key):
    with pytest.raises(ApiError) as caught:
        execute(legacy, key=key)
    assert caught.value.code == "IDEMPOTENCY_KEY_INVALID"
    legacy.db.add.assert_not_called()


def test_retained_adapter_rejects_naive_clock(legacy):
    with pytest.raises(ValueError, match="timezone-aware"):
        execute(legacy, now=datetime(2026, 11, 13))
    legacy.db.add.assert_not_called()


def test_retained_replay_returns_original_and_never_inserts_a_second_run(legacy):
    original = SimpleNamespace(request_sha256=service._sha256({"synthetic": "command"}))
    legacy.db.scalar.side_effect = [original]
    assert execute(legacy) is original
    legacy.db.add.assert_not_called()
    legacy.db.commit.assert_called_once()


@pytest.mark.parametrize(
    "problem,code",
    [
        ("reused_key", "IDEMPOTENCY_KEY_REUSED"),
        ("missing_case", "NOT_FOUND"),
        ("stale_case", "CASE_VERSION_CONFLICT"),
        ("missing_calculation", "NOT_FOUND"),
        ("stale_calculation", "CASE_VERSION_CONFLICT"),
        ("missing_payment", "NOT_FOUND"),
        ("empty_coverage", "COVERAGE_UNSUPPORTED"),
        ("partial_coverage", "COVERAGE_UNSUPPORTED"),
        ("already_allocated", "PAYMENT_ALREADY_ALLOCATED"),
    ],
)
def test_retained_adapter_rolls_back_invalid_or_conflicting_commands(legacy, problem, code):
    if problem == "reused_key":
        legacy.db.scalar.side_effect = [SimpleNamespace(request_sha256="another-command")]
    elif problem == "missing_case":
        legacy.get_case.return_value = None
    elif problem == "stale_case":
        legacy.case.version = 4
    elif problem == "missing_calculation":
        legacy.db.get.return_value = None
    elif problem == "stale_calculation":
        legacy.calculation.case_version = 2
    elif problem == "missing_payment":
        legacy.db.scalars.side_effect = [[]]
    elif problem == "empty_coverage":
        legacy.payload.actual_payment_ids = []
    elif problem == "partial_coverage":
        legacy.db.scalars.side_effect = [[legacy.payment], ["partial"]]
    elif problem == "already_allocated":
        legacy.db.scalar.side_effect = [None, 99]
    with pytest.raises(ApiError) as caught:
        execute(legacy)
    assert caught.value.code == code
    legacy.db.rollback.assert_called_once()
    legacy.db.commit.assert_not_called()


@pytest.mark.parametrize("problem", ["currency", "amount", "expected", "partial", "no_payments"])
def test_retained_adapter_never_invents_a_comparable_variance(legacy, problem):
    if problem == "currency":
        legacy.payment.currency = None
    elif problem == "amount":
        legacy.payment.amount = None
    elif problem == "expected":
        legacy.calculation.above_ea = None
    elif problem == "partial":
        legacy.payload.coverage_status = "partial"
        legacy.payload.match_status = "partial"
    else:
        legacy.payload.coverage_status = "unknown"
        legacy.payload.actual_payment_ids = []
        legacy.db.scalar.side_effect = [None, 0]
    result = execute(legacy)
    assert result.variance is None
    if problem in {"currency", "amount", "no_payments"}:
        assert result.actual_amount is None


def test_retained_adapter_rolls_back_database_write_failure(legacy):
    legacy.db.flush.side_effect = RuntimeError("Synthetic write failure")
    with pytest.raises(RuntimeError, match="Synthetic write failure"):
        execute(legacy)
    legacy.db.rollback.assert_called_once()
    legacy.db.commit.assert_not_called()
