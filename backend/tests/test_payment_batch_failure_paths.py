"""Batch writes keep per-item failures visible without bypassing access or version checks."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4

import pytest

from app.core.errors import ApiError
from app.modules.cases import financial
from app.modules.payments import batch
from app.security.principal import Principal

NOW = datetime(2026, 11, 13, tzinfo=UTC)


@pytest.fixture
def batch_context(monkeypatch):
    db = Mock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    payment_id = uuid4()
    case = SimpleNamespace(id=12, version=1, stage="Paid")
    source = SimpleNamespace(
        semantic_token="a" * 64, amount=Decimal("10.00"), usable=True, issues=()
    )
    snapshot = SimpleNamespace(lines=[SimpleNamespace(case_id=12)], source=source, version=1)
    active = Mock()
    monkeypatch.setattr(batch, "_still_active", active)
    monkeypatch.setattr(batch.store, "_payment", Mock(return_value=SimpleNamespace(id=payment_id)))
    monkeypatch.setattr(batch.store, "read_snapshot", Mock(return_value=snapshot))
    monkeypatch.setattr(batch.store, "load_operation", Mock(return_value=None))
    monkeypatch.setattr(batch, "_case_state", Mock(return_value=("unverified", [])))
    monkeypatch.setattr(batch, "effective_payment", lambda db, row: row)
    monkeypatch.setattr(batch, "_unallocated", Mock(return_value=("ready", [], [], 12)))
    monkeypatch.setattr(batch.workflow, "compare", Mock())
    monkeypatch.setattr(
        batch.workflow, "save_draft", Mock(return_value={"id": str(uuid4()), "version": 1})
    )
    monkeypatch.setattr(
        batch.workflow,
        "preview",
        Mock(return_value={"id": "preview-1", "can_confirm": True, "issues": []}),
    )
    monkeypatch.setattr(batch.workflow, "confirm", Mock())
    db.get.return_value = case
    return SimpleNamespace(
        db=db,
        principal=principal,
        payment_id=payment_id,
        case=case,
        snapshot=snapshot,
        active=active,
    )


def match(ctx):
    return batch._match(
        ctx.db,
        ctx.principal,
        batch.BatchMatchIn(operation_id="synthetic-batch-1", payment_ids=[ctx.payment_id]),
        NOW,
    )


def test_multiple_retained_allocations_are_not_replaced_by_batch_match(batch_context):
    ctx = batch_context
    ctx.snapshot.lines.append(SimpleNamespace(case_id=13))
    result = match(ctx)
    assert result["results"][0]["message"] == "Already allocated across several Cases."
    batch.workflow.save_draft.assert_not_called()
    batch.workflow.compare.assert_not_called()


def test_missing_retained_case_is_a_visible_skipped_payment(batch_context):
    ctx = batch_context
    ctx.db.get.return_value = None
    result = match(ctx)
    assert "no longer available" in result["results"][0]["message"]
    assert result["skipped"] == 1


def test_previously_verified_single_allocation_is_retained(batch_context):
    batch._case_state.return_value = ("matched", [])
    result = match(batch_context)
    assert result["results"][0]["retained"] is True
    assert result["results"][0]["message"] == "Already allocated."
    batch.workflow.compare.assert_not_called()


@pytest.mark.parametrize("problem", ["missing_case", "conflict", "access_expired"])
def test_unverified_retained_allocation_reports_comparison_failure_without_reallocation(
    batch_context, problem
):
    ctx = batch_context
    if problem == "missing_case":
        ctx.db.get.side_effect = [ctx.case, None]
    elif problem == "conflict":
        batch.workflow.compare.side_effect = ApiError(409, "STALE", "Refresh the comparison basis.")
    else:
        ctx.active.side_effect = [None, ApiError(401, "UNAUTHENTICATED", "Session ended.")]
    if problem == "access_expired":
        with pytest.raises(ApiError) as caught:
            match(ctx)
        assert caught.value.status == 401
    else:
        result = match(ctx)
        assert result["results"][0]["message"] in {
            "The allocated Case is no longer available.",
            "Refresh the comparison basis.",
        }
    batch.workflow.save_draft.assert_not_called()
    ctx.db.rollback.assert_called()


def test_newly_blocked_preview_does_not_confirm_any_allocation(batch_context):
    ctx = batch_context
    ctx.snapshot.lines = []
    batch.workflow.preview.return_value = {
        "id": "preview-1",
        "can_confirm": False,
        "issues": ["Source version changed."],
    }
    result = match(ctx)
    assert result["results"][0]["message"] == "Source version changed."
    batch.workflow.confirm.assert_not_called()
    batch.workflow.compare.assert_not_called()


def test_expired_account_aborts_batch_before_accessing_payments(batch_context):
    ctx = batch_context
    ctx.active.side_effect = ApiError(401, "UNAUTHENTICATED", "Session ended.")
    with pytest.raises(ApiError) as caught:
        match(ctx)
    assert caught.value.status == 401
    batch.store._payment.assert_not_called()


@pytest.mark.parametrize(
    "account,status",
    [
        (None, 401),
        (SimpleNamespace(active=False), 401),
        (SimpleNamespace(active=True, capabilities=set(), operations_team_id=None), 403),
    ],
)
def test_item_access_is_revalidated_after_prior_item_commits(monkeypatch, account, status):
    reader = Mock()
    reader.return_value.read_access.return_value = account
    monkeypatch.setattr(batch, "AccountReader", reader)
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    with pytest.raises(ApiError) as caught:
        batch._still_active(Mock(), principal)
    assert caught.value.status == status
    reader.return_value.read_access.assert_called_once_with(principal.user_id, lock=True)


def test_changed_team_is_not_allowed_to_continue_original_batch(monkeypatch):
    reader = Mock()
    reader.return_value.read_access.return_value = SimpleNamespace(
        active=True, capabilities={"operations"}, operations_team_id=uuid4()
    )
    monkeypatch.setattr(batch, "AccountReader", reader)
    with pytest.raises(ApiError) as caught:
        batch._still_active(Mock(), Principal(uuid4(), uuid4(), frozenset({"operations"})))
    assert caught.value.status == 403


@pytest.mark.parametrize(
    "scenario,message",
    [
        ("not_final", "No allocated payment is marked as the final payment"),
        ("too_many", "more than 500 payment records"),
        ("early", "record Payroll's processing confirmation first"),
        ("already_reconciled", "Already reconciled."),
        ("blocked", "Resolve the current difference."),
    ],
)
def test_batch_completion_keeps_ineligible_case_unchanged(
    batch_context, monkeypatch, scenario, message
):
    ctx = batch_context
    ctx.case.stage = (
        "Payroll Processing"
        if scenario in {"not_final", "too_many"}
        else "Requested"
        if scenario == "early"
        else "Reconciled"
        if scenario == "already_reconciled"
        else "Paid"
    )
    actions = {
        "record_paid": {
            "allowed": scenario != "not_final",
            "evidence": [{"id": str(uuid4())}] * (501 if scenario == "too_many" else 1),
        },
        "complete": {
            "allowed": scenario != "blocked",
            "explanation": "Resolve the current difference.",
        },
    }
    monkeypatch.setattr(financial, "financial_actions", Mock(return_value=actions))
    monkeypatch.setattr(financial, "_case", Mock(return_value=ctx.case))
    perform = Mock()
    monkeypatch.setattr(financial, "perform", perform)
    batch._case_state.return_value = ("matched", [])
    result = batch.complete(
        ctx.db,
        ctx.principal,
        batch.BatchCompleteIn(operation_id="synthetic-batch-1", case_ids=[12, 12]),
        NOW,
    )
    assert message in result["results"][0]["message"]
    assert len(result["results"]) == 1
    perform.assert_not_called()
    assert result["reconciled"] == 0


def test_batch_completion_stops_when_access_expires_between_items(batch_context):
    ctx = batch_context
    ctx.active.side_effect = ApiError(401, "UNAUTHENTICATED", "Session ended.")
    with pytest.raises(ApiError) as caught:
        batch.complete(
            ctx.db,
            ctx.principal,
            batch.BatchCompleteIn(operation_id="synthetic-batch-1", case_ids=[12]),
            NOW,
        )
    assert caught.value.status == 401
    ctx.db.rollback.assert_called_once()
