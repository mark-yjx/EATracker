"""Persisted ledger behavior on both SQLite and isolated PostgreSQL schemas."""

from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from threading import Barrier, Event, local
from uuid import UUID, uuid4

import pytest
from case_helpers import create
from pydantic import ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import sessionmaker
from test_actual_payment_imports_api import payload
from test_runtime_permissions import runtime_login  # noqa: F401

from app.core.errors import ApiError
from app.modules.allocations import store
from app.modules.allocations.contracts import (
    AllocationLine,
    DraftContent,
    DraftPayload,
    ReviewOutcome,
)
from app.modules.allocations.models import (
    AllocationDraftRevision,
    AllocationLedgerEntry,
    AllocationOperation,
    AllocationProposal,
    AllocationProposalEvent,
    AllocationProposalLine,
    AllocationProtection,
)
from app.modules.audit.models import AuditEvent
from app.modules.cases.models import Case
from app.modules.payments.models import ActualPayment, ActualPaymentImportRow
from app.security.principal import Principal


def principal(runtime, name="ops-a", *, supervisor=False):
    return Principal(
        runtime["users"][name],
        runtime["team_id"],
        frozenset({"operations", "case_supervisor"} if supervisor else {"operations"}),
    )


def setup(ops, *, amount="3600.00"):
    cases = [create(ops).json()["id"] for _ in range(3)]
    response = ops.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": str(uuid4())},
        json=payload(amount=amount),
    )
    assert response.status_code == 201, response.text
    return cases, UUID(response.json()["rows"][0]["actual_payment"]["id"])


def content(runtime, actor, payment_id, amounts):
    with runtime["factory"]() as db:
        snapshot = store.read_snapshot(db, actor, payment_id)
    return DraftContent(
        payment_id=payment_id,
        source_token=snapshot.source.semantic_token,
        allocation_version=snapshot.version,
        lines=tuple(
            AllocationLine(case_id=case_id, amount=amount, attribution=f"Synthetic Case {case_id}")
            for case_id, amount in amounts.items()
        ),
        reason="Synthetic documented allocation",
    )


def draft(runtime, actor, data, *, parent=None):
    draft_id = uuid4()
    with runtime["factory"].begin() as db:
        store.save_draft_in_transaction(
            db,
            actor,
            data,
            draft_id=draft_id,
            expected_version=0,
            operation_id=str(uuid4()),
            now=runtime["clock"](),
            based_on_proposal_id=parent,
        )
    return draft_id


def submit(runtime, actor, draft_id, *, review=False):
    with runtime["factory"].begin() as db:
        return store.submit_proposal_in_transaction(
            db,
            actor,
            draft_id=draft_id,
            expected_draft_version=1,
            operation_id=str(uuid4()),
            now=runtime["clock"](),
            requires_review=review,
        )


def apply(runtime, actor, proposal, *, operation_id=None):
    with runtime["factory"].begin() as db:
        return store.apply_proposal_in_transaction(
            db,
            actor,
            proposal_id=proposal.resource_id,
            expected_event_version=proposal.version,
            operation_id=operation_id or str(uuid4()),
            now=runtime["clock"](),
        )


def snapshot(runtime, actor, payment_id):
    with runtime["factory"]() as db:
        return store.read_snapshot(db, actor, payment_id)


def test_partial_allocation_and_atomic_replacement_preserve_source_and_unchanged_case(
    ops_a, runtime
):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    initial = {cases[0]: "1000.00", cases[1]: "1200.00", cases[2]: "100.00"}
    first = submit(
        runtime, actor, draft(runtime, actor, content(runtime, actor, payment_id, initial))
    )
    assert snapshot(runtime, actor, payment_id).allocated == 0
    result = apply(runtime, actor, first)
    assert result.version == 1
    assert snapshot(runtime, actor, payment_id).remaining == Decimal("1300.00")

    replacement = {**initial, cases[0]: "800.00", cases[1]: "1400.00"}
    second = submit(
        runtime, actor, draft(runtime, actor, content(runtime, actor, payment_id, replacement))
    )
    assert second.changed_case_ids == tuple(cases[:2])
    apply(runtime, principal(runtime, "ops-b"), second)
    current = snapshot(runtime, actor, payment_id)
    assert current.version == 2
    assert current.allocated == Decimal("2300.00")
    assert {line.case_id: line.amount for line in current.lines} == {
        case_id: Decimal(amount) for case_id, amount in replacement.items()
    }
    with runtime["factory"]() as db:
        assert db.get(ActualPayment, payment_id).amount == "3600.00"
        assert db.scalar(select(func.count()).select_from(AllocationLedgerEntry)) == 2
        assert all(case.stage == "Requested" for case in db.scalars(select(Case)))


def test_incomplete_draft_survives_new_session_but_cannot_be_submitted(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    fields = {"reason": "", "lines": [{"case_id": None, "amount": "", "attribution": ""}]}
    draft_id = draft(runtime, actor, DraftPayload(payment_id=payment_id, fields=fields))
    with runtime["factory"]() as db:
        saved = store.read_draft(db, actor, draft_id)
        assert saved.content["lines"] == fields["lines"]
        assert saved.content["reason"] == ""
    with pytest.raises(ApiError) as error:
        submit(runtime, actor, draft_id)
    assert error.value.code == "ALLOCATION_DRAFT_INCOMPLETE"
    assert snapshot(runtime, actor, payment_id).allocated == 0
    with runtime["factory"]() as db, pytest.raises(ApiError) as error:
        store.read_draft(db, principal(runtime, "ops-b"), draft_id)
    assert error.value.status == 404
    with runtime["factory"]() as db, pytest.raises(ApiError):
        store.read_draft(db, Principal(actor.user_id, uuid4(), actor.capabilities), draft_id)


def test_retries_recover_result_without_double_ledger_or_audit(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    proposal = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "0.01"})),
    )
    operation_id = str(uuid4())
    first = apply(runtime, actor, proposal, operation_id=operation_id)
    assert apply(runtime, actor, proposal, operation_id=operation_id) == first
    with runtime["factory"]() as db:
        assert store.load_operation(db, actor, operation_id) == first
        assert db.scalar(select(func.count()).select_from(AllocationLedgerEntry)) == 1
        assert (
            db.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.event_type == "allocation.applied")
            )
            == 1
        )
    with runtime["factory"].begin() as db, pytest.raises(ApiError) as error:
        store.apply_proposal_in_transaction(
            db,
            actor,
            proposal_id=proposal.resource_id,
            expected_event_version=2,
            operation_id=operation_id,
            now=runtime["clock"](),
        )
    assert error.value.code == "IDEMPOTENCY_KEY_REUSED"


def test_disjoint_pending_proposals_coexist_but_overlapping_changes_are_blocked(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    first = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "2200.00"})),
        review=True,
    )
    second_draft = draft(runtime, actor, content(runtime, actor, payment_id, {cases[1]: "1800.00"}))
    second = submit(runtime, actor, second_draft, review=True)
    with pytest.raises(ApiError) as error:
        submit(
            runtime,
            actor,
            draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "1000.00"})),
        )
    assert error.value.code == "ALLOCATION_PROPOSAL_OVERLAP"
    assert snapshot(runtime, actor, payment_id).allocated == 0
    apply(runtime, principal(runtime, "ops-b", supervisor=True), first)
    with pytest.raises(ApiError) as error:
        apply(runtime, principal(runtime, "ops-b", supervisor=True), second)
    assert error.value.code == "ALLOCATION_NOT_REVIEWABLE"
    with runtime["factory"]() as db:
        assert store.read_draft(db, actor, second_draft).version == 1
        assert (
            db.scalar(
                select(AllocationProposalEvent.status)
                .where(AllocationProposalEvent.proposal_id == second.resource_id)
                .order_by(AllocationProposalEvent.version.desc())
                .limit(1)
            )
            == "needs_update"
        )


def test_concurrent_confirmations_share_payment_lock_and_never_overallocate(ops_a, runtime):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("This test proves PostgreSQL transaction/advisory-lock behavior.")
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    proposals = [
        submit(
            runtime,
            actor,
            draft(runtime, actor, content(runtime, actor, payment_id, {case_id: amount})),
        )
        for case_id, amount in zip(cases[:2], ("2200.00", "1800.00"), strict=True)
    ]
    barrier = Barrier(2)

    def confirm(proposal):
        barrier.wait(timeout=10)
        try:
            return apply(runtime, actor, proposal).version
        except ApiError as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(confirm, proposals))
    assert results.count(1) == 1
    assert results.count("ALLOCATION_NOT_REVIEWABLE") == 1
    current = snapshot(runtime, actor, payment_id)
    assert current.allocated in (Decimal("2200.00"), Decimal("1800.00"))
    assert current.remaining >= 0


def test_same_semantic_import_does_not_invalidate_but_changed_money_does(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    before = snapshot(runtime, actor, payment_id)
    proposal = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "100.00"})),
    )
    repeated = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "same-money"},
        json=payload(amount="3600.000"),
    )
    assert repeated.status_code == 201
    assert (
        snapshot(runtime, actor, payment_id).source.semantic_token == before.source.semantic_token
    )
    apply(runtime, actor, proposal)
    fresh = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "200.00"})),
    )
    changed = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "changed-money"},
        json=payload(amount="3599.99"),
    )
    assert changed.status_code == 201
    with pytest.raises(ApiError) as error:
        apply(runtime, actor, fresh)
    assert error.value.code == "SOURCE_VERSION_CONFLICT"
    assert error.value.details == {
        "current_source_token": snapshot(runtime, actor, payment_id).source.semantic_token
    }
    with runtime["factory"]() as db:
        assert store._latest_event(db, fresh.resource_id).status == "needs_update"
    assert snapshot(runtime, actor, payment_id).allocated == Decimal("100.00")


@pytest.mark.parametrize("amount", ["-1.00", "0.00", "3.001"])
def test_unusable_source_is_retained_but_cannot_supply_positive_allocations(ops_a, runtime, amount):
    cases, payment_id = setup(ops_a, amount=amount)
    actor = principal(runtime)
    saved = draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "0.01"}))
    with pytest.raises(ApiError) as error:
        submit(runtime, actor, saved)
    assert error.value.code == "ALLOCATION_SOURCE_UNUSABLE"
    with runtime["factory"]() as db:
        assert db.get(ActualPayment, payment_id).amount == amount


@pytest.mark.parametrize("amount", ["1.001", "NaN", "-0.01", 1.01])
def test_allocation_precision_never_rounds(amount):
    with pytest.raises(ValidationError):
        AllocationLine(case_id=1, amount=amount, attribution="Synthetic attribution")


def test_overallocation_rejects_whole_group_and_retains_draft(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    saved = draft(
        runtime,
        actor,
        content(runtime, actor, payment_id, {cases[0]: "2200.00", cases[1]: "1800.00"}),
    )
    with pytest.raises(ApiError) as error:
        submit(runtime, actor, saved)
    assert error.value.code == "ALLOCATION_BALANCE_CONFLICT"
    with runtime["factory"]() as db:
        assert store.read_draft(db, actor, saved).version == 1
        assert db.scalar(select(func.count()).select_from(AllocationProposal)) == 0


def test_material_editor_cannot_approve_after_another_person_submits(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    author = principal(runtime, supervisor=True)
    teammate = principal(runtime, "ops-b", supervisor=True)
    data = content(runtime, author, payment_id, {cases[0]: "1000.00"})
    original = submit(runtime, author, draft(runtime, author, data), review=True)
    with runtime["factory"].begin() as db:
        store.record_review_outcome_in_transaction(
            db,
            teammate,
            proposal_id=original.resource_id,
            expected_event_version=1,
            outcome=ReviewOutcome.RETURNED,
            reason="Correct the attribution evidence",
            operation_id=str(uuid4()),
            now=runtime["clock"](),
        )
    copied = draft(runtime, teammate, data, parent=original.resource_id)
    replacement = submit(runtime, teammate, copied, review=True)
    for reviewer in (author, teammate):
        with pytest.raises(ApiError) as error:
            apply(runtime, reviewer, replacement)
        assert error.value.code == "ALLOCATION_SELF_REVIEW_FORBIDDEN"
    with runtime["factory"]() as db:
        proposal = db.get(AllocationProposal, replacement.resource_id)
        # The copier only resubmitted: the original financial editor remains,
        # and the separate submitted_by field also excludes the copier.
        assert set(proposal.material_editor_ids) == {str(author.user_id)}
    independent = principal(runtime, "supervisor", supervisor=True)
    apply(runtime, independent, replacement)


def test_persisted_completion_protection_survives_case_reopening(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    initial = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "1000.00"})),
    )
    apply(runtime, actor, initial)
    with runtime["factory"].begin() as db:
        store.protect_ledger_in_transaction(
            db,
            actor,
            payment_id=payment_id,
            expected_version=1,
            case_ids={cases[0]},
            conclusion_reference="synthetic-completion-1",
            now=runtime["clock"](),
        )
        db.get(Case, cases[0]).stage = "Paid"
    correction = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "999.99"})),
    )
    with runtime["factory"]() as db:
        assert db.get(AllocationProposal, correction.resource_id).requires_review
    with pytest.raises(ApiError):
        apply(runtime, actor, correction)
    assert snapshot(runtime, actor, payment_id).allocated == Decimal("1000.00")


def test_archived_affected_case_prevents_any_partial_commit(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    proposal = submit(
        runtime,
        actor,
        draft(
            runtime,
            actor,
            content(runtime, actor, payment_id, {cases[0]: "1000.00", cases[1]: "1200.00"}),
        ),
    )
    with runtime["factory"].begin() as db:
        db.get(Case, cases[1]).deprecated_at = runtime["clock"]()
    with pytest.raises(ApiError) as error:
        apply(runtime, actor, proposal)
    assert error.value.code == "ALLOCATION_CASE_ARCHIVED"
    assert snapshot(runtime, actor, payment_id).allocated == 0
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(AllocationLedgerEntry)) == 0


def test_caller_failure_rolls_back_ledger_receipt_audit_and_case_effects(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    proposal = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "100.00"})),
    )
    operation_id = str(uuid4())
    with pytest.raises(RuntimeError), runtime["factory"].begin() as db:
        store.apply_proposal_in_transaction(
            db,
            actor,
            proposal_id=proposal.resource_id,
            expected_event_version=1,
            operation_id=operation_id,
            now=runtime["clock"](),
        )
        db.get(Case, cases[0]).stage = "Paid"
        raise RuntimeError("Synthetic dependent Case failure")
    with runtime["factory"]() as db:
        assert db.get(Case, cases[0]).stage == "Requested"
        assert store.load_operation(db, actor, operation_id) is None
        assert db.scalar(select(func.count()).select_from(AllocationLedgerEntry)) == 0
        assert (
            db.scalar(
                select(func.count())
                .select_from(AuditEvent)
                .where(AuditEvent.event_type == "allocation.applied")
            )
            == 0
        )


def test_all_histories_reject_mutation_and_delete(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    proposal = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "100.00"})),
        review=True,
    )
    apply(runtime, principal(runtime, "ops-b", supervisor=True), proposal)
    tables = (
        AllocationDraftRevision,
        AllocationProposal,
        AllocationProposalLine,
        AllocationProposalEvent,
        AllocationLedgerEntry,
        AllocationOperation,
        AllocationProtection,
    )
    for model in tables:
        for statement in (update(model).values(id=uuid4()), delete(model)):
            with pytest.raises(DBAPIError), runtime["factory"].begin() as db:
                db.execute(statement)
    assert snapshot(runtime, actor, payment_id).allocated == Decimal("100.00")


def test_wrong_team_and_admin_only_cannot_operate(ops_a, runtime):
    _, payment_id = setup(ops_a)
    for actor in (
        Principal(runtime["users"]["admin"], None, frozenset({"account_admin"})),
        Principal(runtime["users"]["ops-a"], uuid4(), frozenset({"operations"})),
    ):
        with runtime["factory"]() as db, pytest.raises(ApiError):
            store.read_snapshot(db, actor, payment_id)


def test_new_completion_after_submission_cannot_bypass_review(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    first = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "100.00"})),
    )
    apply(runtime, actor, first)
    correction = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "99.99"})),
    )
    with runtime["factory"].begin() as db:
        store.protect_ledger_in_transaction(
            db,
            actor,
            payment_id=payment_id,
            expected_version=1,
            case_ids={cases[0]},
            conclusion_reference="concurrent-completion",
            now=runtime["clock"](),
        )
    with pytest.raises(ApiError) as error:
        apply(runtime, actor, correction)
    assert error.value.code == "ALLOCATION_REVIEW_REQUIRED"
    assert snapshot(runtime, actor, payment_id).allocated == Decimal("100.00")


def test_stale_draft_requires_refresh_even_when_money_remains_available(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    stale = draft(runtime, actor, content(runtime, actor, payment_id, {cases[1]: "10.00"}))
    first = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "10.00"})),
    )
    apply(runtime, actor, first)
    with pytest.raises(ApiError) as error:
        submit(runtime, actor, stale)
    assert error.value.code == "ALLOCATION_VERSION_CONFLICT"
    assert snapshot(runtime, actor, payment_id).remaining == Decimal("3590.00")
    with runtime["factory"]() as db:
        assert store.read_draft(db, actor, stale).version == 1


def test_unchanged_archived_case_does_not_block_other_case_changes(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    amounts = {cases[0]: "100.00", cases[1]: "100.00", cases[2]: "100.00"}
    apply(
        runtime,
        actor,
        submit(runtime, actor, draft(runtime, actor, content(runtime, actor, payment_id, amounts))),
    )
    with runtime["factory"].begin() as db:
        db.get(Case, cases[2]).deprecated_at = runtime["clock"]()
    changed = {**amounts, cases[0]: "99.99", cases[1]: "100.01"}
    proposal = submit(
        runtime, actor, draft(runtime, actor, content(runtime, actor, payment_id, changed))
    )
    assert proposal.changed_case_ids == tuple(cases[:2])
    apply(runtime, actor, proposal)
    assert snapshot(runtime, actor, payment_id).allocated == Decimal("300.00")


def test_large_integer_cents_survive_storage_without_binary_rounding(ops_a, runtime):
    amount = "9999999999999999.99"
    cases, payment_id = setup(ops_a, amount=amount)
    actor = principal(runtime)
    proposal = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: amount})),
    )
    apply(runtime, actor, proposal)
    assert snapshot(runtime, actor, payment_id).allocated == Decimal(amount)
    assert snapshot(runtime, actor, payment_id).remaining == 0


def test_runtime_role_can_confirm_using_only_append_access_to_ledger(ops_a, runtime, runtime_login):  # noqa: F811
    cases, payment_id = setup(ops_a)
    engine, _role = runtime_login
    limited = {**runtime, "factory": sessionmaker(engine, expire_on_commit=False)}
    actor = principal(runtime)
    proposal = submit(
        limited,
        actor,
        draft(limited, actor, content(limited, actor, payment_id, {cases[0]: "100.00"})),
    )
    apply(limited, actor, proposal)
    assert snapshot(limited, actor, payment_id).allocated == Decimal("100.00")


@pytest.mark.parametrize(
    ("original_currency", "redelivery_currency"), [("AUD", "USD"), ("USD", "AUD")]
)
def test_batch_currency_change_is_conflict_even_when_importer_calls_it_duplicate(
    ops_a, runtime, original_currency, redelivery_currency
):
    case_id = create(ops_a).json()["id"]
    source = payload(amount="100.00")
    source["currency"] = original_currency
    source["rows"][0]["currency"] = None
    response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "currency-fallback"},
        json=source,
    )
    assert response.status_code == 201
    payment_id = UUID(response.json()["rows"][0]["actual_payment"]["id"])
    actor = principal(runtime)
    before = snapshot(runtime, actor, payment_id)
    assert before.source.currency == original_currency
    assert before.source.usable == (original_currency == "AUD")
    if original_currency == "AUD":
        proposal = submit(
            runtime,
            actor,
            draft(runtime, actor, content(runtime, actor, payment_id, {case_id: "100.00"})),
        )
        apply(runtime, actor, proposal)
    response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "changed-fallback"},
        json={**source, "currency": redelivery_currency},
    )
    assert response.status_code == 201
    assert response.json()["rows"][0]["outcome"] == "duplicate"
    after = snapshot(runtime, actor, payment_id)
    assert after.source.currency == original_currency
    assert after.source.semantic_token != before.source.semantic_token
    assert not after.source.usable
    assert "source_conflict" in after.source.issues
    assert after.allocated == (Decimal("100.00") if original_currency == "AUD" else 0)
    with runtime["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(ActualPayment)) == 1
        assert db.scalar(select(func.count()).select_from(ActualPaymentImportRow)) == 2
    if original_currency == "USD":
        saved = draft(runtime, actor, content(runtime, actor, payment_id, {case_id: "100.00"}))
        with pytest.raises(ApiError) as error:
            submit(runtime, actor, saved)
        assert error.value.code == "ALLOCATION_SOURCE_UNUSABLE"


@pytest.mark.parametrize("row_currency", ["AUD", "USD"])
def test_explicit_row_currency_ignores_unrelated_batch_currency_changes(
    ops_a, runtime, row_currency
):
    source = payload(amount="100.00")
    source["rows"][0]["currency"] = row_currency
    response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "explicit-currency"},
        json=source,
    )
    assert response.status_code == 201
    payment_id = UUID(response.json()["rows"][0]["actual_payment"]["id"])
    actor = principal(runtime)
    before = snapshot(runtime, actor, payment_id)
    response = ops_a.post(
        "/api/actual-payment-imports",
        headers={"Idempotency-Key": "unrelated-batch-currency"},
        json={**source, "currency": "USD"},
    )
    assert response.status_code == 201
    assert response.json()["rows"][0]["outcome"] == "duplicate"
    after = snapshot(runtime, actor, payment_id)
    assert after.source.currency == row_currency
    assert after.source.semantic_token == before.source.semantic_token
    assert after.source.usable == before.source.usable == (row_currency == "AUD")
    assert "source_conflict" not in after.source.issues


def test_review_audit_records_review_reason_not_original_proposal_reason(ops_a, runtime):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    proposal = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "100.00"})),
        review=True,
    )
    with runtime["factory"].begin() as db:
        store.record_review_outcome_in_transaction(
            db,
            principal(runtime, "ops-b", supervisor=True),
            proposal_id=proposal.resource_id,
            expected_event_version=1,
            outcome=ReviewOutcome.RETURNED,
            reason="Specific missing payroll attribution",
            operation_id=str(uuid4()),
            now=runtime["clock"](),
        )
    with runtime["factory"]() as db:
        audit = db.scalar(select(AuditEvent).where(AuditEvent.event_type == "allocation.returned"))
        assert audit.reason == "Specific missing payroll attribution"
        assert (
            db.get(AllocationProposal, proposal.resource_id).reason
            == "Synthetic documented allocation"
        )


def test_protection_and_apply_serialize_before_reading_the_effective_head(
    ops_a, runtime, monkeypatch
):
    cases, payment_id = setup(ops_a)
    actor = principal(runtime)
    apply(
        runtime,
        actor,
        submit(
            runtime,
            actor,
            draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "100.00"})),
        ),
    )
    correction = submit(
        runtime,
        actor,
        draft(runtime, actor, content(runtime, actor, payment_id, {cases[0]: "99.99"})),
    )
    thread_context = local()
    read_head, release_protection, apply_started, apply_finished = (Event() for _ in range(4))
    original_head = store._head

    def paused_head(db, identifier):
        value = original_head(db, identifier)
        if getattr(thread_context, "protecting", False):
            read_head.set()
            assert release_protection.wait(timeout=10)
        return value

    monkeypatch.setattr(store, "_head", paused_head)

    def protect():
        thread_context.protecting = True
        with runtime["factory"].begin() as db:
            store.protect_ledger_in_transaction(
                db,
                actor,
                payment_id=payment_id,
                expected_version=1,
                case_ids={cases[0]},
                conclusion_reference="concurrent-protected-conclusion",
                now=runtime["clock"](),
            )

    def confirm():
        apply_started.set()
        try:
            return apply(runtime, actor, correction)
        except ApiError as error:
            return error.code
        finally:
            apply_finished.set()

    with ThreadPoolExecutor(max_workers=2) as pool:
        protecting = pool.submit(protect)
        assert read_head.wait(timeout=10)
        applying = pool.submit(confirm)
        try:
            assert apply_started.wait(timeout=10)
            assert not apply_finished.wait(timeout=0.2)
        finally:
            release_protection.set()
        protecting.result(timeout=10)
        assert applying.result(timeout=10) == "ALLOCATION_REVIEW_REQUIRED"
    assert snapshot(runtime, actor, payment_id).allocated == Decimal("100.00")
