"""Financial completion requires current allocated payment evidence and fixed operation identity."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from case_helpers import create

from app.core.errors import ApiError
from app.modules.cases import financial
from app.modules.payments import assessment_refresh, source_views
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def ctx(monkeypatch):
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations", "case_supervisor"}))
    case = NS(
        id=12,
        version=1,
        stage="Requested",
        actual_paid_on=None,
        financial_recheck_reason=None,
        deprecated_at=None,
        open_blockers=[],
    )
    for name in ["begin_write", "lock_keys", "lock_payments"]:
        monkeypatch.setattr(financial, name, MagicMock())
    monkeypatch.setattr(financial, "_case", lambda *args, **kwargs: case)
    return NS(db=db, principal=principal, case=case)


def test_financial_case_lock_detects_new_dependencies(ctx, monkeypatch):
    monkeypatch.setattr(financial, "_payments", MagicMock(side_effect=[[], [NS(id=uuid4())]]))
    with pytest.raises(ApiError) as error:
        financial._lock_case_evidence(ctx.db, ctx.principal, 12)
    assert error.value.code == "CASE_EVIDENCE_CHANGED"


@pytest.mark.parametrize(
    "date_value,timestamp,expected",
    [(None, NOW.replace(tzinfo=None), "2026-11-14"), ("not-a-date", None, None), (12, None, None)],
)
def test_payment_completion_uses_retained_source_date_and_never_invents_a_missing_one(
    ctx, monkeypatch, date_value, timestamp, expected
):
    payment = NS(
        id=uuid4(),
        source_payload={"payment_date": date_value},
        paid_at=timestamp,
        source_name="Synthetic",
        external_row_id="TX-1",
    )
    monkeypatch.setattr(financial, "_payments", lambda *_: [payment])
    monkeypatch.setattr(source_views, "effective_payment", lambda _db, p: p)
    monkeypatch.setattr(
        financial.store,
        "read_snapshot",
        lambda *_: NS(
            version=1,
            lines=[NS(case_id=12, amount=Decimal("10"))],
            source=NS(usable=True, semantic_token="fixed", currency="AUD"),
        ),
    )
    ctx.db.scalar.return_value = NS(source_token="fixed")
    result = financial._allocation_evidence(ctx.db, ctx.principal, ctx.case)
    if expected:
        assert result[0]["payment_date"] == expected and not result[0]["final"]
    else:
        assert result == []


def test_completion_is_blocked_by_unresolved_case_blockers_even_with_current_financial_basis(
    ctx, monkeypatch
):
    for name in [
        "approved_hours",
        "agreed_rate",
        "work_start_date",
        "work_end_date",
        "chartfield",
        "ps_code",
        "business_reference",
    ]:
        setattr(ctx.case, name, None)
    ctx.case.open_blockers = [NS(id=1)]
    monkeypatch.setattr(
        financial,
        "get_reconciliation",
        lambda *args, **kwargs: NS(
            snapshot=NS(
                run_id=uuid4(),
                run_version=1,
                difference_reviewed=True,
                financial_completion_eligible=True,
            )
        ),
    )
    monkeypatch.setattr(financial, "_allocation_evidence", lambda *_: [])
    monkeypatch.setattr(financial, "_payment_valid", lambda *_: True)
    allowed, reason, basis = financial._completion_basis(ctx.db, ctx.principal, ctx.case)
    assert not allowed and "outstanding blockers" in reason and basis["run_version"] == 1


@pytest.mark.parametrize(
    "kind,body,code",
    [
        ("payment_confirmed", "payment", "PAYMENT_STAGE_INVALID"),
        ("reconciliation_reopened", "reopen", "REOPEN_STAGE_INVALID"),
        ("unknown", "base", "FINANCIAL_ACTION_INVALID"),
        ("payment_confirmed", "reused", "IDEMPOTENCY_KEY_REUSED"),
    ],
)
def test_financial_operations_reject_invalid_stage_action_or_reused_identity(
    ctx, monkeypatch, kind, body, code
):
    common = dict(operation_id="fixed-operation", expected_version=1, reason="Checked source")
    data = (
        financial.PaymentCompletionIn(**common, evidence_ids=[uuid4()])
        if body in {"payment", "reused"}
        else financial.ReopenIn(**common)
        if body == "reopen"
        else financial.FinancialActionIn(**common)
    )
    ctx.db.scalar.return_value = NS(request_sha256="different") if body == "reused" else None
    monkeypatch.setattr(financial, "_lock_case_evidence", lambda *_: ctx.case)
    with pytest.raises(ApiError) as error:
        financial.perform(ctx.db, ctx.principal, 12, kind, data, NOW)
    assert error.value.code == code
    ctx.db.rollback.assert_called_once()
    ctx.db.add.assert_not_called()


def test_repeated_recheck_does_not_append_an_unchanged_financial_event(ctx, monkeypatch):
    ctx.case.stage = "Paid"
    ctx.case.financial_recheck_reason = "Evidence changed"
    monkeypatch.setattr(financial, "_latest", lambda *_: None)
    monkeypatch.setattr(assessment_refresh, "queue_refresh", MagicMock())
    saved = MagicMock()
    monkeypatch.setattr(financial.service, "_save", saved)
    financial.payment_impact(ctx.db, ctx.principal, {12}, NOW, "Evidence changed")
    saved.assert_not_called()
    assessment_refresh.queue_refresh.assert_called_once_with(ctx.db, ctx.principal, {12}, NOW)


def test_financial_actions_route_and_unknown_operation_recovery_are_read_only(ops_a):
    case = create(ops_a).json()
    response = ops_a.get(f"/api/cases/{case['id']}/financial-actions")
    assert response.status_code == 200 and response.json()["case_id"] == case["id"]
    response = ops_a.get("/api/case-financial-operations/missing-operation")
    assert response.status_code == 404
    assert response.json()["error"]["message"] == "The financial operation was not found."
