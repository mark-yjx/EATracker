"""Financial adapters preserve operation identity and fail closed on stale ledger context."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.core.errors import ApiError
from app.modules.allocations.contracts import AllocationLine, OperationResult, ReviewOutcome
from app.modules.payments import workflow
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def ctx(monkeypatch):
    principal = Principal(uuid4(), uuid4(), frozenset({"operations", "case_supervisor"}))
    db = MagicMock()
    payment = SimpleNamespace(id=uuid4(), source_name="Synthetic ledger")
    for name in (
        "lock_operation",
        "lock_payments",
        "lock_keys",
        "queue_refresh",
        "commit_with_refresh",
        "append_event",
    ):
        monkeypatch.setattr(workflow, name, MagicMock())
    monkeypatch.setattr(workflow.store, "_payment", MagicMock(return_value=payment))
    monkeypatch.setattr(workflow.store, "_start", MagicMock(return_value=("request-hash", None)))
    monkeypatch.setattr(
        workflow.store, "_finish", lambda _db, _principal, _hash, result, _now: result
    )
    return SimpleNamespace(principal=principal, db=db, payment=payment)


@pytest.mark.parametrize(
    "stage,blocked", [("Requested", False), ("Paid", True), ("Reconciled", True)]
)
def test_absent_lifecycle_integration_cannot_correct_a_paid_or_completed_case(
    ctx, monkeypatch, stage, blocked
):
    monkeypatch.setattr(workflow, "financial_module", lambda: None)
    ctx.db.scalars.return_value = [SimpleNamespace(stage=stage)]
    if blocked:
        with pytest.raises(ApiError) as error:
            workflow.payment_impact(ctx.db, ctx.principal, [12], NOW, "Correction")
        assert error.value.code == "LIFECYCLE_INTEGRATION_REQUIRED"
    else:
        workflow.payment_impact(ctx.db, ctx.principal, [12], NOW, "Correction")


@pytest.mark.parametrize("available,recorded", [(False, False), (True, False), (True, True)])
def test_operation_recovery_consults_financial_receipt_without_repeating_a_write(
    ctx, monkeypatch, available, recorded
):
    monkeypatch.setattr(workflow.store, "load_operation", lambda *_: None)
    receipt = {"id": "original-operation", "state": "succeeded", "message": "Retained"}
    lookup = MagicMock(return_value=receipt if recorded else None)
    monkeypatch.setattr(
        workflow,
        "financial_module",
        lambda: SimpleNamespace(load_financial_operation=lookup) if available else None,
    )
    if recorded:
        assert workflow.recover(ctx.db, ctx.principal, "original-operation") == receipt
        lookup.assert_called_once_with(ctx.db, ctx.principal, "original-operation")
    else:
        with pytest.raises(ApiError) as error:
            workflow.recover(ctx.db, ctx.principal, "original-operation")
        assert error.value.code == "NOT_FOUND"
    ctx.db.add.assert_not_called()
    ctx.db.commit.assert_not_called()


def draft(ctx):
    return SimpleNamespace(
        payment_id=ctx.payment.id,
        version=1,
        content={
            "payment_id": str(ctx.payment.id),
            "source_token": "a" * 64,
            "allocation_version": 0,
            "currency": "AUD",
            "lines": [],
            "reason": "Checked evidence",
        },
    )


@pytest.mark.parametrize(
    "fault,code",
    [
        ("wrong_payment", "NOT_FOUND"),
        ("stale_version", "DRAFT_VERSION_CONFLICT"),
        ("incomplete", "ALLOCATION_DRAFT_INCOMPLETE"),
        ("changed_under_lock", "DRAFT_VERSION_CONFLICT"),
    ],
)
def test_preview_revalidates_saved_draft_identity_and_version_under_lock(
    ctx, monkeypatch, fault, code
):
    revision = draft(ctx)
    if fault == "wrong_payment":
        revision.payment_id = uuid4()
    if fault == "stale_version":
        revision.version = 2
    if fault == "incomplete":
        revision.content = {}
    read = MagicMock(return_value=revision)
    if fault == "changed_under_lock":
        read.side_effect = [revision, SimpleNamespace(version=2)]
    monkeypatch.setattr(workflow.store, "read_draft", read)
    monkeypatch.setattr(workflow.store, "read_snapshot", lambda *_: SimpleNamespace(lines=()))
    monkeypatch.setattr(workflow, "related_payments", lambda *_: [])
    with pytest.raises(ApiError) as error:
        workflow.preview(
            ctx.db,
            ctx.principal,
            ctx.payment.id,
            workflow.Preview(draft_id=uuid4(), expected_draft_version=1),
            lock=fault == "changed_under_lock",
        )
    assert error.value.code == code
    ctx.db.add.assert_not_called()


@pytest.mark.parametrize(
    "fault,code",
    [
        ("missing_case", "NOT_FOUND"),
        ("foreign_team", "NOT_FOUND"),
        ("new_related_payment", "ALLOCATION_CONTEXT_CHANGED"),
    ],
)
def test_group_preview_requires_every_case_and_related_payment_in_the_locked_scope(
    ctx, monkeypatch, fault, code
):
    line = AllocationLine(case_id=12, amount="10.00", attribution="Evidence")
    snapshot = SimpleNamespace(lines=(line,), payment_id=ctx.payment.id)
    monkeypatch.setattr(workflow.store, "allocation_changes", lambda *_: {12})
    ctx.db.scalars.return_value = (
        []
        if fault == "missing_case"
        else [
            SimpleNamespace(
                id=12,
                operations_team_id=uuid4()
                if fault == "foreign_team"
                else ctx.principal.operations_team_id,
            )
        ]
    )
    monkeypatch.setattr(workflow, "related_payments", lambda *_: [SimpleNamespace(id=uuid4())])
    with pytest.raises(ApiError) as error:
        workflow._impact_preview(
            ctx.db,
            ctx.principal,
            snapshot,
            [line],
            "Correction",
            draft_version=1,
            lock=True,
            locked_payment_ids={ctx.payment.id},
        )
    assert error.value.code == code


def test_unchanged_allocation_snapshot_cannot_be_confirmed_as_a_new_group(ctx, monkeypatch):
    snapshot = SimpleNamespace(
        lines=(),
        payment_id=ctx.payment.id,
        version=1,
        source=SimpleNamespace(currency="AUD", amount=Decimal("10.00"), semantic_token="a" * 64),
    )
    monkeypatch.setattr(workflow.store, "allocation_changes", lambda *_: set())
    monkeypatch.setattr(workflow.store, "_proposals", lambda *_: [])
    monkeypatch.setattr(workflow, "allocation_totals", lambda *_args, **_kwargs: ({}, {}))
    ctx.db.scalars.return_value = []
    result = workflow._impact_preview(
        ctx.db, ctx.principal, snapshot, [], "No change", draft_version=1
    )
    assert not result["can_confirm"] and result["issues"] == [
        "The draft does not change an allocation."
    ]
    assert result["remaining"] == {"amount": "10.00", "currency": "AUD"}


def test_replaying_a_saved_draft_requires_the_original_immutable_revision(ctx, monkeypatch):
    receipt = OperationResult(
        operation_id="saved", kind="workflow_draft", resource_id=uuid4(), version=1
    )
    monkeypatch.setattr(workflow.store, "_start", lambda *_: ("hash", receipt))
    ctx.db.scalar.return_value = None
    body = workflow.SaveDraft(
        operation_id="saved",
        expected_draft_version=0,
        source_version="a" * 64,
        allocation_version=0,
        lines=[],
    )
    with pytest.raises(ApiError) as error:
        workflow.save_draft(ctx.db, ctx.principal, ctx.payment.id, body, NOW)
    assert error.value.code == "NOT_FOUND"
    ctx.db.rollback.assert_called_once()
    workflow.commit_with_refresh.assert_not_called()


@pytest.mark.parametrize(
    "decision,outcome",
    [
        ("return_changes", ReviewOutcome.RETURNED),
        ("reject", ReviewOutcome.REJECTED_ISSUE_REMAINS),
        ("preserve_original", ReviewOutcome.REJECTED_ORIGINAL_PRESERVED),
        ("withdraw", ReviewOutcome.WITHDRAWN),
    ],
)
def test_review_outcomes_preserve_fixed_proposal_identity_and_rollback_free_receipt(
    ctx, monkeypatch, decision, outcome
):
    proposal = SimpleNamespace(id=uuid4(), payment_id=ctx.payment.id)
    monkeypatch.setattr(workflow.store, "_proposal", lambda *_: proposal)
    recorded = MagicMock(
        return_value=OperationResult(
            operation_id="child",
            kind="review",
            resource_id=proposal.id,
            version=2,
            changed_case_ids=(12,),
        )
    )
    monkeypatch.setattr(workflow.store, "record_review_outcome_in_transaction", recorded)
    impact = MagicMock()
    monkeypatch.setattr(workflow, "payment_impact", impact)
    body = workflow.Review(
        operation_id="review",
        proposal_id=proposal.id,
        expected_version=1,
        decision=decision,
        reason="Checked original evidence",
    )
    result = workflow.review(ctx.db, ctx.principal, ctx.payment.id, body, NOW)
    assert result["id"] == "review" and result["state"] == "succeeded"
    assert recorded.call_args.kwargs["outcome"] == outcome
    assert recorded.call_args.kwargs["expected_event_version"] == 1
    impact.assert_called_once_with(
        ctx.db,
        ctx.principal,
        (12,),
        NOW,
        "Checked original evidence",
        preserve_original=decision == "preserve_original",
    )
    ctx.db.rollback.assert_not_called()
    workflow.commit_with_refresh.assert_called_once()


@pytest.mark.parametrize(
    "fault,code", [("wrong_payment", "NOT_FOUND"), ("blank_reason", "ALLOCATION_REASON_REQUIRED")]
)
def test_review_rejects_mismatched_proposal_and_blank_reason_before_writing(
    ctx, monkeypatch, fault, code
):
    proposal = SimpleNamespace(
        id=uuid4(), payment_id=uuid4() if fault == "wrong_payment" else ctx.payment.id
    )
    monkeypatch.setattr(workflow.store, "_proposal", lambda *_: proposal)
    body = workflow.Review(
        operation_id="review",
        proposal_id=proposal.id,
        expected_version=1,
        decision="reject",
        reason=" " if fault == "blank_reason" else "Reviewed",
    )
    with pytest.raises(ApiError) as error:
        workflow.review(ctx.db, ctx.principal, ctx.payment.id, body, NOW)
    assert error.value.code == code
    ctx.db.rollback.assert_called_once()
    workflow.append_event.assert_not_called()


@pytest.mark.parametrize("kind", ["review", "compare"])
def test_completed_operation_replays_only_the_original_receipt(ctx, monkeypatch, kind):
    receipt = OperationResult(
        operation_id="original",
        kind="workflow_" + kind,
        resource_id=uuid4(),
        version=2,
        changed_case_ids=(12,),
    )
    monkeypatch.setattr(workflow.store, "_start", lambda *_: ("hash", receipt))
    if kind == "review":
        result = workflow.review(
            ctx.db,
            ctx.principal,
            ctx.payment.id,
            workflow.Review(
                operation_id="original",
                proposal_id=receipt.resource_id,
                expected_version=1,
                decision="approve",
                reason="Reviewed",
            ),
            NOW,
        )
        workflow.queue_refresh.assert_called_once_with(ctx.db, ctx.principal, (12,), NOW)
    else:
        result = workflow.compare(
            ctx.db,
            ctx.principal,
            12,
            ctx.payment.id,
            workflow.Compare(operation_id="original", expected_case_version=1),
            NOW,
        )
    assert result["id"] == "original"
    workflow.store._payment.assert_not_called()
    workflow.commit_with_refresh.assert_called_once()


@pytest.mark.parametrize(
    "fault,code",
    [
        ("missing_case", "NOT_FOUND"),
        ("missing_calculation", "CALCULATION_REQUIRED"),
        ("missing_source", "NOT_FOUND"),
    ],
)
def test_explicit_comparison_requires_current_case_calculation_and_retained_source(
    ctx, monkeypatch, fault, code
):
    ctx.db.scalar.side_effect = (
        [None]
        if fault == "missing_case"
        else [12, None if fault == "missing_calculation" else SimpleNamespace(id=1)]
    )
    monkeypatch.setattr(workflow, "latest_source", lambda *_: None)
    with pytest.raises(ApiError) as error:
        workflow.compare(
            ctx.db,
            ctx.principal,
            12,
            ctx.payment.id,
            workflow.Compare(operation_id="compare", expected_case_version=1),
            NOW,
        )
    assert error.value.code == code
    ctx.db.rollback.assert_called_once()
    workflow.commit_with_refresh.assert_not_called()
