"""Independent source approval refuses stale, unusable and archived dependencies."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.core.errors import ApiError
from app.modules.cases import financial
from app.modules.payments import source_review as service
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)
TOKEN = "a" * 64


@pytest.fixture
def ctx(monkeypatch):
    principal = Principal(uuid4(), uuid4(), frozenset({"operations", "case_supervisor"}))
    db = MagicMock()
    payment = NS(
        id=uuid4(), source_name="Synthetic ledger", operations_team_id=principal.operations_team_id
    )
    row = NS(
        id=uuid4(), import_id=uuid4(), submitted_payload={"amount": "100.00", "currency": "AUD"}
    )
    prior = NS(
        proposal_id=uuid4(),
        row_id=row.id,
        status="pending",
        version=1,
        source_token=TOKEN,
        allocation_version=0,
        submitted_by_user_id=uuid4(),
        material_editor_ids=[],
        superseded_hashes=[],
    )
    snapshot = NS(
        version=0,
        source=NS(
            semantic_token=TOKEN,
            issues=["source_conflict"],
            currency="AUD",
            amount_basis="above_ea_supplement",
        ),
        allocated=Decimal("0"),
        lines=(),
    )
    monkeypatch.setattr(service.store, "_start", lambda *_: ("hash", None))
    monkeypatch.setattr(service.store, "_payment", lambda *_: payment)
    monkeypatch.setattr(service.store, "read_snapshot", lambda *_: snapshot)
    monkeypatch.setattr(service, "_rows", lambda *_: [row])
    monkeypatch.setattr(service, "_events", lambda *_: [prior])
    monkeypatch.setattr(service, "lock_payments", MagicMock())
    monkeypatch.setattr(financial, "payment_dependents", lambda *_: {12})
    monkeypatch.setattr(service, "read_source", lambda *_: NS(usable=False))
    db.get.return_value = NS(currency="AUD", amount_basis="above_ea_supplement")
    db.scalars.return_value = []
    return NS(principal=principal, db=db, payment=payment, row=row, prior=prior, snapshot=snapshot)


def submit(ctx, **kwargs):
    return service.Submit(
        operation_id="source-submit",
        row_id=ctx.row.id,
        source_token=TOKEN,
        allocation_version=0,
        reason="Checked evidence",
        **kwargs,
    )


def review(ctx, **kwargs):
    return service.Review(
        operation_id="source-review",
        proposal_id=ctx.prior.proposal_id,
        expected_version=1,
        decision="approve",
        reason="Checked evidence",
        **kwargs,
    )


@pytest.mark.parametrize(
    "fault,code",
    [
        ("reason", "REASON_REQUIRED"),
        ("token", "SOURCE_CHANGED"),
        ("version", "SOURCE_CHANGED"),
        ("missing_row", "NOT_FOUND"),
        ("pending", "SOURCE_REVIEW_PENDING"),
    ],
)
def test_source_submission_revalidates_frozen_context(ctx, fault, code):
    body = submit(ctx)
    if fault == "reason":
        body.reason = "  "
    if fault == "token":
        body.source_token = "b" * 64
    if fault == "version":
        body.allocation_version = 1
    if fault == "missing_row":
        body.row_id = uuid4()
    with pytest.raises(ApiError) as error:
        service.perform(ctx.db, ctx.principal, ctx.payment.id, body, NOW)
    assert error.value.code == code
    ctx.db.rollback.assert_called_once()
    ctx.db.add.assert_not_called()


@pytest.mark.parametrize(
    "fault,code",
    [
        ("missing", "NOT_FOUND"),
        ("decided", "SOURCE_REVIEW_CHANGED"),
        ("version", "SOURCE_REVIEW_CHANGED"),
        ("archived", "SOURCE_RESTORE_REQUIRED"),
        ("unresolved", "SOURCE_CONFLICT_REMAINS"),
    ],
)
def test_source_approval_revalidates_proposal_and_dependent_cases(ctx, monkeypatch, fault, code):
    body = review(ctx)
    if fault == "missing":
        body.proposal_id = uuid4()
    if fault == "decided":
        ctx.prior.status = "approved"
    if fault == "version":
        body.expected_version = 2
    if fault == "archived":
        ctx.db.scalars.return_value = [NS(deprecated_at=NOW)]
    with pytest.raises(ApiError) as error:
        service.perform(ctx.db, ctx.principal, ctx.payment.id, body, NOW)
    assert error.value.code == code
    ctx.db.rollback.assert_called_once()
    ctx.db.commit.assert_not_called()
    if fault == "unresolved":
        event = ctx.db.add.call_args.args[0]
        assert event.status == "approved" and event.row_id == ctx.row.id
    else:
        ctx.db.add.assert_not_called()


@pytest.mark.parametrize(
    "amount,currency",
    [
        ("broken", "AUD"),
        (None, "AUD"),
        ("NaN", "AUD"),
        ("Infinity", "AUD"),
        ("0", "AUD"),
        ("-1", "AUD"),
        ("1.001", "AUD"),
        ("100", "USD"),
    ],
)
def test_source_approval_requires_positive_finite_aud_cents(ctx, amount, currency):
    ctx.row.submitted_payload = {"amount": amount, "currency": currency}
    with pytest.raises(ApiError) as error:
        service.perform(ctx.db, ctx.principal, ctx.payment.id, review(ctx), NOW)
    assert error.value.code == "SOURCE_NOT_ALLOCATABLE"
    ctx.db.add.assert_not_called()
    ctx.db.rollback.assert_called_once()
