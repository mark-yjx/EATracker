"""Case coordination and payment read models fail closed on inconsistent persisted state."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from sqlalchemy.exc import IntegrityError

from app.core.errors import ApiError
from app.modules.cases import financial, service
from app.modules.cases.schemas import ActionCreate, BlockerReview, BlockerWithdraw
from app.modules.cases.workflow import Stage
from app.modules.payments import projections
from app.modules.payments import service as payment_service
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def ctx(monkeypatch):
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations", "case_supervisor"}))
    case = NS(
        id=12,
        version=1,
        owner_user_id=uuid4(),
        operations_team_id=principal.operations_team_id,
        payment_id="AEA-12",
        subject="Synthetic case",
        stage="Paid",
        deprecated_at=None,
    )
    monkeypatch.setattr(service, "_locked_case", lambda *_: case)
    return NS(db=db, principal=principal, case=case)


def test_paid_date_tracking_records_only_the_explicit_paid_transition():
    case = NS(paid_at=None)
    service._track_paid_at(case, Stage.PAID, NOW)
    assert case.paid_at == NOW
    service._track_paid_at(case, Stage.APPROVED, NOW)
    assert case.paid_at is None


def test_due_date_source_without_date_is_not_payment_timing_evidence():
    with pytest.raises(ApiError) as error:
        service._require_due_date_source(
            NS(expected_payment_date=None, expected_payment_date_source="Memo")
        )
    assert "body.expected_payment_date" in error.value.fields


@pytest.mark.parametrize("operation", ["review", "withdraw"])
def test_blocker_review_and_withdrawal_require_the_original_blocker(ctx, monkeypatch, operation):
    monkeypatch.setattr(service.queries, "get_blocker", lambda *_: None)
    common = dict(expected_version=1, submission_id="original", note="Checked source")
    with pytest.raises(ApiError) as error:
        if operation == "review":
            service.review_blocker(
                ctx.db, ctx.principal, 12, 7, BlockerReview(**common, decision="approve"), now=NOW
            )
        else:
            service.withdraw_blocker_resolution(
                ctx.db, ctx.principal, 12, 7, BlockerWithdraw(**common), now=NOW
            )
    assert error.value.code == "NOT_FOUND"
    ctx.db.rollback.assert_called_once()


def test_blocker_review_rechecks_case_version_before_deciding(ctx, monkeypatch):
    monkeypatch.setattr(service.queries, "get_blocker", lambda *_: NS(id=7))
    monkeypatch.setattr(service, "_resolution_replay", lambda *_: False)
    monkeypatch.setattr(
        service, "_version_conflict", lambda *_: ApiError(409, "CASE_VERSION_CONFLICT", "Changed")
    )
    with pytest.raises(ApiError) as error:
        service.review_blocker(
            ctx.db,
            ctx.principal,
            12,
            7,
            BlockerReview(
                expected_version=2, submission_id="review", note="Checked", decision="approve"
            ),
            now=NOW,
        )
    assert error.value.code == "CASE_VERSION_CONFLICT"
    ctx.db.add.assert_not_called()


def test_handover_requires_reason_even_beneath_request_validation(ctx, monkeypatch):
    recipient = NS(
        user_id=uuid4(),
        active=True,
        operations_team_id=ctx.principal.operations_team_id,
        capabilities={"operations"},
    )
    monkeypatch.setattr(service, "require_account_change_lock", MagicMock())
    monkeypatch.setattr(
        service, "AccountReader", lambda _: NS(read_access=lambda *args, **kwargs: recipient)
    )
    with pytest.raises(ApiError) as error:
        service.transfer_case(
            ctx.db,
            ctx.principal,
            12,
            NS(expected_version=1, new_owner_user_id=recipient.user_id, reason="  "),
            now=NOW,
        )
    assert "body.reason" in error.value.fields
    assert ctx.case.owner_user_id != recipient.user_id


def test_restore_revalidates_archived_case_after_locking_evidence(ctx, monkeypatch):
    monkeypatch.setattr(financial, "_lock_case_evidence", lambda *args, **kwargs: None)
    with pytest.raises(ApiError) as error:
        service.restore_case(
            ctx.db, ctx.principal, 12, NS(expected_version=1, reason="Restore"), now=NOW
        )
    assert error.value.code == "NOT_FOUND"
    ctx.db.rollback.assert_called_once()


@pytest.mark.parametrize("winner", ["case_and_action", "missing_case", "missing_action"])
def test_one_active_action_unique_index_recovers_only_a_visible_winning_action(
    ctx, monkeypatch, winner
):
    conflict = IntegrityError("insert", {}, Exception("one active action"))
    ctx.db.flush.side_effect = conflict
    monkeypatch.setattr(
        service,
        "_active_actions",
        MagicMock(side_effect=[{}, {12: NS(id=9)} if winner != "missing_action" else {}]),
    )
    monkeypatch.setattr(
        service.queries, "get_case", lambda *_: None if winner == "missing_case" else ctx.case
    )
    monkeypatch.setattr(
        service,
        "_already_active",
        lambda *_: ApiError(409, "ACTION_ALREADY_ACTIVE", "Read the saved action"),
    )
    with pytest.raises(ApiError if winner == "case_and_action" else IntegrityError) as error:
        service.add_action(
            ctx.db,
            ctx.principal,
            12,
            ActionCreate(expected_version=1, description="Follow up"),
            now=NOW,
        )
    if winner == "case_and_action":
        assert error.value.code == "ACTION_ALREADY_ACTIVE"
    ctx.db.commit.assert_not_called()
    assert ctx.db.rollback.call_count >= 1


def test_allocation_totals_do_not_include_other_cases_in_the_same_shared_payment(ctx, monkeypatch):
    payment = NS(id=uuid4())
    monkeypatch.setattr(projections, "related_payments", lambda *_: [payment])
    monkeypatch.setattr(
        projections.store,
        "read_snapshot",
        lambda *_: NS(
            version=2,
            source=NS(semantic_token="fixed", currency="AUD", usable=True),
            lines=[NS(case_id=12, amount=Decimal("10")), NS(case_id=99, amount=Decimal("90"))],
        ),
    )
    totals, dependencies = projections.allocation_totals(ctx.db, ctx.principal, {12}, "AUD")
    assert totals == {12: Decimal("10")} and len(dependencies) == 1


@pytest.mark.parametrize(
    "status,stale,expected",
    [
        ("accepted_difference", False, "accepted"),
        ("accepted_difference", True, "needs_evidence"),
        ("pending_review", False, "in_review"),
        ("rejected", False, "needs_evidence"),
        (None, False, "needs_evidence"),
    ],
)
def test_case_payment_progress_distinguishes_current_acceptance_pending_review_and_stale_evidence(
    ctx, monkeypatch, status, stale, expected
):
    ctx.db.get.return_value = None
    ctx.db.scalar.return_value = None
    snapshot = NS(
        stale=stale,
        comparison=NS(kind="under", variance=NS(amount="10")),
        difference_reviewed=False,
        financial_completion_blockers=["Missing evidence"],
        financial_completion_eligible=False,
    )
    assessment = NS(model_dump=lambda **_: {"state": "needs_action"})
    monkeypatch.setattr(
        payment_service,
        "get_reconciliation",
        lambda *args, **kwargs: NS(
            snapshot=snapshot,
            investigation=NS(entries=[NS(status=status)] if status else []),
            assessment=assessment,
        ),
    )
    result = projections.case_progress(ctx.db, ctx.principal, ctx.case, Decimal("10"), now=NOW)
    assert (
        result["handling"] == expected
        and not result["reconciled"]
        and result["owner_needs_assignment"]
    )


def test_timed_projection_requires_a_real_assessment(ctx, monkeypatch):
    ctx.db.get.return_value = None
    ctx.db.scalar.return_value = None
    monkeypatch.setattr(
        payment_service,
        "get_reconciliation",
        lambda *args, **kwargs: NS(snapshot=None, investigation=NS(entries=[]), assessment=None),
    )
    with pytest.raises(RuntimeError, match="must include its assessment"):
        projections.case_progress(ctx.db, ctx.principal, ctx.case, Decimal("0"), now=NOW)


@pytest.mark.parametrize("retained", [False, True])
def test_unusable_unlinked_payment_sources_remain_visible_as_pending_evidence(
    ctx, monkeypatch, retained
):
    payment = NS(
        id=uuid4(),
        source_name="Synthetic",
        source_reference="Ledger",
        amount_basis="above_ea_supplement",
        paid_at=None,
    )
    ctx.db.scalars.return_value = [payment]
    monkeypatch.setattr(projections, "effective_payment", lambda _db, row: row)
    monkeypatch.setattr(
        projections, "latest_source", lambda *_: NS(coverage_status="partial") if retained else None
    )
    monkeypatch.setattr(
        projections.store,
        "read_snapshot",
        lambda *_: NS(
            lines=(),
            allocated=Decimal("0"),
            remaining=None,
            source=NS(usable=False, currency="AUD", amount=None, issues=["source_conflict"]),
        ),
    )
    result = projections.payment_sources(
        ctx.db, ctx.principal, view="actionable", limit=20, offset=0, now=NOW
    )
    assert result["total"] == int(retained)
    if retained:
        assert result["items"][0]["assessment"] == {
            "state": "pending_verification",
            "reasons": [
                {"code": code, "kind": "pending"}
                for code in ["SOURCE_UNUSABLE", "COVERAGE_INCOMPLETE", "SOURCE_NOT_LINKED"]
            ],
        }
        assert result["items"][0]["unallocated_amount"] is None and result["unlinked_sources"] == 1
