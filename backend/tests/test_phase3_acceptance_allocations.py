"""Payment API + allocation store integration, pending the delivered package 01 baseline.

These exercise ledger guarantees only, not package 02 HTTP orchestration or Case completion.
"""

from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from decimal import Decimal
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from case_helpers import create
from sqlalchemy import event
from test_phase3_acceptance_intake import import_payments, payment_payload
from test_phase3_acceptance_intake import isolated_database_only as isolated_database_only

from app.core.errors import ApiError
from app.security.principal import Principal


@pytest.fixture
def allocation_contract():
    store = pytest.importorskip("app.modules.allocations.store", reason="Package 01 not integrated")
    contracts = pytest.importorskip("app.modules.allocations.contracts")
    return store, contracts


def prepare(runtime, ops, allocation_contract):
    store, contracts = allocation_contract
    response = import_payments(ops, payment_payload(), str(uuid4()))
    payment_id = UUID(response["rows"][0]["actual_payment"]["id"])
    cases = [create(ops).json()["id"] for _ in range(2)]
    actors = [
        Principal(runtime["users"][name], runtime["team_id"], frozenset({"operations"}))
        for name in ("ops-a", "ops-b")
    ]

    def proposal(actor, amounts):
        with runtime["factory"]() as db:
            current = store.read_snapshot(db, actor, payment_id)
        content = contracts.DraftContent(
            payment_id=payment_id,
            source_token=current.source.semantic_token,
            allocation_version=current.version,
            lines=tuple(
                contracts.AllocationLine(
                    case_id=case, amount=amount, attribution="Synthetic obligation evidence"
                )
                for case, amount in amounts.items()
            ),
            reason="Phase 3 synthetic allocation acceptance",
        )
        draft_id = uuid4()
        with runtime["factory"].begin() as db:
            store.save_draft_in_transaction(
                db,
                actor,
                content,
                draft_id=draft_id,
                expected_version=0,
                operation_id=str(uuid4()),
                now=runtime["clock"](),
            )
        with runtime["factory"].begin() as db:
            submitted = store.submit_proposal_in_transaction(
                db,
                actor,
                draft_id=draft_id,
                expected_draft_version=1,
                operation_id=str(uuid4()),
                now=runtime["clock"](),
                requires_review=False,
            )
        return draft_id, submitted

    def apply(actor, submitted, operation_id):
        with runtime["factory"].begin() as db:
            return store.apply_proposal_in_transaction(
                db,
                actor,
                proposal_id=submitted.resource_id,
                expected_event_version=submitted.version,
                operation_id=operation_id,
                now=runtime["clock"](),
            )

    return store, payment_id, cases, actors, proposal, apply


def test_a07_a10_partial_ledger_and_recovered_operation(runtime, ops_a, allocation_contract):
    store, payment_id, cases, actors, propose, apply = prepare(runtime, ops_a, allocation_contract)
    _, submitted = propose(actors[0], {cases[0]: "1000.00", cases[1]: "1200.00"})
    with runtime["factory"]() as db:
        assert store.read_snapshot(db, actors[0], payment_id).allocated == Decimal("0")
    operation_id = str(uuid4())
    original = apply(actors[0], submitted, operation_id)
    recovered = apply(actors[0], submitted, operation_id)
    assert recovered == original
    with runtime["factory"]() as db:
        current = store.read_snapshot(db, actors[0], payment_id)
        assert current.allocated == Decimal("2200.00")
        assert current.remaining == Decimal("1400.00")
        assert current.version == 1


def test_a09_shared_source_race_keeps_losing_draft(runtime, ops_a, allocation_contract):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Independent PostgreSQL transactions required")
    store, payment_id, cases, actors, propose, apply = prepare(runtime, ops_a, allocation_contract)
    proposals = [
        propose(actors[0], {cases[0]: "2200.00"}),
        propose(actors[1], {cases[1]: "1800.00"}),
    ]
    barrier = Barrier(2)
    context = ContextVar("phase3_allocation_race", default=None)

    def checkout(connection, record, proxy):
        state = context.get()
        if state is not None and not state["entered"]:
            state["entered"] = True
            state["pid"] = connection.info.backend_pid
            barrier.wait(timeout=10)

    def run(index):
        state = {"entered": False}
        token = context.set(state)
        try:
            try:
                result = apply(actors[index], proposals[index][1], str(uuid4()))
                return index, state["pid"], result
            except ApiError:
                return index, state["pid"], None
        finally:
            context.reset(token)

    event.listen(runtime["engine"], "checkout", checkout)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(run, range(2)))
    finally:
        event.remove(runtime["engine"], "checkout", checkout)
    assert results[0][1] != results[1][1]
    assert sum(result is not None for _, _, result in results) == 1
    loser = next(index for index, _, result in results if result is None)
    with runtime["factory"]() as db:
        current = store.read_snapshot(db, actors[0], payment_id)
        assert current.allocated in {Decimal("2200.00"), Decimal("1800.00")}
        assert current.remaining >= 0
        assert current.version == 1
        assert store.read_draft(db, actors[loser], proposals[loser][0]) is not None


def test_a16_caller_transaction_rollback_leaves_whole_ledger_unchanged(
    runtime, ops_a, allocation_contract
):
    store, payment_id, cases, actors, propose, _ = prepare(runtime, ops_a, allocation_contract)
    _, submitted = propose(actors[0], {cases[0]: "1000.00", cases[1]: "1200.00"})
    with pytest.raises(RuntimeError, match="synthetic downstream failure"):
        with runtime["factory"].begin() as db:
            store.apply_proposal_in_transaction(
                db,
                actors[0],
                proposal_id=submitted.resource_id,
                expected_event_version=submitted.version,
                operation_id=str(uuid4()),
                now=runtime["clock"](),
            )
            raise RuntimeError("synthetic downstream failure")
    with runtime["factory"]() as db:
        current = store.read_snapshot(db, actors[0], payment_id)
        assert current.version == 0
        assert current.allocated == Decimal("0")
        assert current.remaining == Decimal("3600.00")
