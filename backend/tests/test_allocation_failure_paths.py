"""Ledger invariants hold beneath the HTTP adapters and across retained revisions."""

from datetime import UTC, datetime
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.core.errors import ApiError
from app.modules.allocations import store
from app.modules.allocations.contracts import (
    DraftContent,
    DraftPayload,
    OperationResult,
    ReviewOutcome,
)
from app.modules.payments import allocation
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def ctx(monkeypatch):
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations", "case_supervisor"}))
    payment = NS(id=uuid4(), source_name="Synthetic")
    monkeypatch.setattr(store, "_start", lambda *_: ("hash", None))
    monkeypatch.setattr(store, "_payment", lambda *_: payment)
    monkeypatch.setattr(store, "lock_keys", MagicMock())
    monkeypatch.setattr(store, "lock_payments", MagicMock())
    monkeypatch.setattr(store, "begin_write", MagicMock())
    monkeypatch.setattr(store, "_finish", lambda _db, _principal, _hash, result, _now: result)
    return NS(db=db, principal=principal, payment=payment)


def test_naive_allocation_clock_is_rejected():
    with pytest.raises(ValueError, match="timezone-aware"):
        store._now(datetime(2026, 11, 14))


@pytest.mark.parametrize("operation", ["", " ", " padded", "padded ", "x" * 101])
def test_operation_identity_validation_precedes_database_access(operation):
    db = MagicMock()
    with pytest.raises(ApiError) as error:
        store._start(
            db, Principal(uuid4(), uuid4(), frozenset({"operations"})), operation, "save", {}
        )
    assert error.value.code == "OPERATION_ID_INVALID"
    db.execute.assert_not_called()


def test_all_requested_cases_must_exist(ctx):
    ctx.db.scalars.return_value = []
    with pytest.raises(ApiError) as error:
        store._cases(ctx.db, ctx.principal, {12}, editing=set())
    assert error.value.code == "NOT_FOUND"


@pytest.mark.parametrize("target", ["event", "proposal", "api_proposal", "api_event"])
def test_missing_retained_proposals_and_events_are_not_found(ctx, target):
    ctx.db.scalar.return_value = None
    ctx.db.get.return_value = None
    with pytest.raises(ApiError) as error:
        if target == "event":
            store._latest_event(ctx.db, uuid4())
        elif target == "proposal":
            store._proposal(ctx.db, ctx.principal, uuid4())
        elif target == "api_proposal":
            allocation.read_allocation_proposal(ctx.db, ctx.principal, uuid4())
        else:
            allocation._proposal_out(
                ctx.db,
                ctx.principal,
                NS(id=uuid4(), operations_team_id=ctx.principal.operations_team_id),
            )
    assert error.value.code == "NOT_FOUND"


def save(ctx, **overrides):
    args = dict(draft_id=uuid4(), expected_version=1, operation_id="draft", now=NOW)
    args.update(overrides)
    return store.save_draft_in_transaction(
        ctx.db, ctx.principal, DraftPayload(payment_id=ctx.payment.id, fields={}), **args
    )


@pytest.mark.parametrize(
    "fault,code",
    [
        ("owner", "NOT_FOUND"),
        ("payment", "DRAFT_PAYMENT_CONFLICT"),
        ("version", "DRAFT_VERSION_CONFLICT"),
        ("parent", "DRAFT_PARENT_CONFLICT"),
        ("parent_payment", "DRAFT_PAYMENT_CONFLICT"),
    ],
)
def test_retained_draft_identity_version_and_parent_cannot_be_rewritten(
    ctx, monkeypatch, fault, code
):
    parent_id = uuid4()
    previous = NS(
        owner_user_id=ctx.principal.user_id,
        operations_team_id=ctx.principal.operations_team_id,
        payment_id=ctx.payment.id,
        material_editor_ids=[],
        content={},
        version=1,
        based_on_proposal_id=parent_id,
    )
    ctx.db.scalar.return_value = previous
    monkeypatch.setattr(store, "_proposal", lambda *_: NS(payment_id=uuid4()))
    if fault == "owner":
        previous.owner_user_id = uuid4()
    if fault == "payment":
        previous.payment_id = uuid4()
    if fault == "version":
        previous.version = 2
    with pytest.raises(ApiError) as error:
        save(ctx, based_on_proposal_id=uuid4() if fault == "parent" else None)
    assert error.value.code == code
    ctx.db.add.assert_not_called()


def test_replaying_a_draft_returns_original_receipt_without_creating_a_revision(ctx, monkeypatch):
    receipt = OperationResult(
        operation_id="draft", kind="save_draft", resource_id=uuid4(), version=2
    )
    monkeypatch.setattr(store, "_start", lambda *_: ("hash", receipt))
    assert save(ctx) is receipt
    ctx.db.add.assert_not_called()


def test_new_revision_retains_parent_and_all_original_material_editors(ctx, monkeypatch):
    parent_id = uuid4()
    editor = uuid4()
    submitter = uuid4()
    ctx.db.scalar.return_value = NS(
        owner_user_id=ctx.principal.user_id,
        operations_team_id=ctx.principal.operations_team_id,
        payment_id=ctx.payment.id,
        material_editor_ids=[str(editor)],
        content={},
        version=1,
        based_on_proposal_id=parent_id,
    )
    monkeypatch.setattr(
        store,
        "_proposal",
        lambda *_: NS(
            payment_id=ctx.payment.id, material_editor_ids=[], submitted_by_user_id=submitter
        ),
    )
    save(ctx)
    revision = ctx.db.add.call_args.args[0]
    assert revision.based_on_proposal_id == parent_id and set(revision.material_editor_ids) == {
        str(editor),
        str(submitter),
    }


@pytest.mark.parametrize(
    "fault,code", [("version", "DRAFT_VERSION_CONFLICT"), ("unchanged", "ALLOCATION_NO_CHANGE")]
)
def test_submission_rechecks_current_draft_and_requires_changed_allocations(
    ctx, monkeypatch, fault, code
):
    content = DraftContent(
        payment_id=ctx.payment.id,
        source_token="a" * 64,
        allocation_version=0,
        lines=(),
        reason="Checked source",
    )
    draft = NS(
        version=2 if fault == "version" else 1,
        payment_id=ctx.payment.id,
        content=content.model_dump(mode="json"),
    )
    monkeypatch.setattr(store, "_draft", lambda *_: draft)
    monkeypatch.setattr(store, "read_snapshot", lambda *_: NS(source=None, lines=()))
    for name in ["_check_basis", "require_balance", "require_correction_reason"]:
        monkeypatch.setattr(store, name, MagicMock())
    monkeypatch.setattr(store, "allocation_changes", lambda *_: set())
    with pytest.raises(ApiError) as error:
        store.submit_proposal_in_transaction(
            ctx.db,
            ctx.principal,
            draft_id=uuid4(),
            expected_draft_version=1,
            operation_id="submit",
            now=NOW,
            requires_review=False,
        )
    assert error.value.code == code
    ctx.db.add.assert_not_called()


@pytest.mark.parametrize(
    "fault,code",
    [
        ("empty_reference", None),
        ("long_reference", None),
        ("missing_head", "ALLOCATION_VERSION_CONFLICT"),
        ("wrong_version", "ALLOCATION_VERSION_CONFLICT"),
        ("unlinked_case", "ALLOCATION_CASE_NOT_LINKED"),
    ],
)
def test_completion_protection_requires_immutable_reference_and_linked_current_ledger(
    ctx, monkeypatch, fault, code
):
    monkeypatch.setattr(
        store,
        "_head",
        lambda *_: (
            None
            if fault == "missing_head"
            else NS(version=2 if fault == "wrong_version" else 1, proposal_id=uuid4())
        ),
    )
    monkeypatch.setattr(store, "_lines", lambda *_: [])
    with pytest.raises(ApiError if code else ValueError) as error:
        store.protect_ledger_in_transaction(
            ctx.db,
            ctx.principal,
            payment_id=ctx.payment.id,
            expected_version=1,
            case_ids={12},
            conclusion_reference=""
            if fault == "empty_reference"
            else "x" * 201
            if fault == "long_reference"
            else "immutable-conclusion",
            now=NOW,
        )
    if code:
        assert error.value.code == code
    ctx.db.add.assert_not_called()


@pytest.mark.parametrize(
    "fault,code",
    [
        ("reason", "ALLOCATION_REASON_REQUIRED"),
        ("long_reason", "ALLOCATION_REASON_REQUIRED"),
        ("version", "ALLOCATION_NOT_REVIEWABLE"),
        ("decided", "ALLOCATION_NOT_REVIEWABLE"),
        ("foreign_withdraw", "FORBIDDEN"),
    ],
)
def test_fixed_review_outcomes_require_reason_current_status_and_original_withdrawer(
    ctx, monkeypatch, fault, code
):
    monkeypatch.setattr(
        store, "_proposal", lambda *_: NS(payment_id=ctx.payment.id, submitted_by_user_id=uuid4())
    )
    monkeypatch.setattr(
        store,
        "_latest_event",
        lambda *_: NS(
            version=2 if fault == "version" else 1,
            status="applied" if fault == "decided" else "pending_review",
        ),
    )
    with pytest.raises(ApiError) as error:
        store.record_review_outcome_in_transaction(
            ctx.db,
            ctx.principal,
            proposal_id=uuid4(),
            expected_event_version=1,
            outcome=ReviewOutcome.WITHDRAWN,
            reason=" "
            if fault == "reason"
            else "x" * 2001
            if fault == "long_reason"
            else "Withdraw own proposal",
            operation_id="review",
            now=NOW,
        )
    assert error.value.code == code
    ctx.db.add.assert_not_called()


def test_payment_draft_adapter_rolls_back_failed_ledger_save(ctx, monkeypatch):
    monkeypatch.setattr(
        store,
        "save_draft_in_transaction",
        MagicMock(side_effect=RuntimeError("database unavailable")),
    )
    with pytest.raises(RuntimeError, match="database unavailable"):
        allocation.save_allocation_draft(
            ctx.db,
            ctx.principal,
            ctx.payment.id,
            uuid4(),
            expected_version=0,
            operation_id="save",
            fields={},
            now=NOW,
            based_on_proposal_id=None,
        )
    ctx.db.rollback.assert_called_once()
    ctx.db.commit.assert_not_called()
