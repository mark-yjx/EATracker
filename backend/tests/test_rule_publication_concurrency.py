"""Concurrent rule publication must preserve the cross-rule date invariant."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, BrokenBarrierError

import pytest
from test_supervisor_ea_rules import _rule_payload

from app.core.errors import ApiError
from app.modules.audit.checkpoints import deliver_pending
from app.modules.calculations import supervisor
from app.modules.calculations.queries import covering_rules
from app.modules.calculations.supervisor_schemas import EARuleAction, EARuleCreate
from app.security.principal import Principal


def test_overlapping_concurrent_publications_cannot_both_become_eligible(runtime, monkeypatch):
    """Separate valid rule rows must still enforce the cross-rule overlap invariant."""
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Requires PostgreSQL transaction locking.")
    principal = Principal(runtime["users"]["supervisor"], None, frozenset({"ea_rule_admin"}))
    ids = []
    for suffix in ("A", "B"):
        data = EARuleCreate(**_rule_payload(f"EA-REVIEW-RACE-{suffix}"))
        with runtime["factory"]() as db:
            rule = supervisor.create_rule(db, principal, runtime["clock"], data)
            supervisor.validate_rule(
                db,
                principal,
                runtime["clock"],
                rule.id,
                EARuleAction(expected_lifecycle_version=1, reason="Synthetic review validation"),
            )
            ids.append(rule.id)
    rendezvous = Barrier(2)
    concurrent_transition = Barrier(2)
    original = supervisor._append_transition

    def synchronized_append(*args, **kwargs):
        # Hold the first request after its overlap check. An unprotected second
        # request can now pass the same check; a serialized request waits until
        # the first commits and then must reject the overlapping publication.
        if kwargs["action"] == "published":
            try:
                concurrent_transition.wait(timeout=0.5)
            except BrokenBarrierError:
                pass
        return original(*args, **kwargs)

    monkeypatch.setattr(supervisor, "_append_transition", synchronized_append)

    def publish(rule_id):
        with runtime["factory"]() as db:
            rendezvous.wait(timeout=10)
            try:
                result = supervisor.publish_rule(
                    db,
                    principal,
                    runtime["clock"],
                    rule_id,
                    EARuleAction(expected_lifecycle_version=2, reason="Synthetic review publish"),
                )
                return {"id": rule_id, "status": result.lifecycle_state}
            except ApiError as error:
                return {"id": rule_id, "error": error.code}

    with ThreadPoolExecutor(max_workers=2) as executor:
        outcomes = list(executor.map(publish, ids))
    assert sum(item.get("status") == "publish_pending" for item in outcomes) == 1
    assert sum(item.get("error") == "EA_RULE_OVERLAP" for item in outcomes) == 1
    if runtime["settings"].checkpoint_storage_mode == "moto":
        deliver_pending(runtime["factory"], runtime["settings"])
    with runtime["factory"]() as db:
        eligible = [rule.id for rule in covering_rules(db, data.effective_from, data.effective_to)]
    assert len(set(eligible) & set(ids)) <= 1, {"outcomes": outcomes, "eligible": eligible}
