"""Compare every supplied payment without treating ambiguous legacy attribution as a match."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.modules.payments import service
from app.modules.payments.models import ReconciliationPayment
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.mark.parametrize(
    "scenario,expected,phrase",
    [
        ("legacy", "ambiguous", "prior comparison"),
        ("other_obligation", "unknown", "linked to another Case"),
        ("unusable", "ambiguous", "stale or has unresolved"),
        ("unknown_identifier", "ambiguous", "identifier type is unconfirmed"),
        ("unrecognised_identifier", "unknown", "explicitly identified internal"),
        ("missing_conflict_payment", "unknown", None),
        ("empty_partial", "unknown", None),
    ],
)
def test_comparison_disposition_preserves_legacy_uncertainty_and_exclusions(
    monkeypatch, scenario, expected, phrase
):
    db = MagicMock()
    db.get_bind.return_value.dialect.name = "sqlite"
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    case = NS(id=12, version=1, payment_id="AEA-12")
    calc = NS(
        id=4,
        calculation_version=1,
        rule_version="EA-1",
        above_ea=Decimal("100"),
        validation_status="valid",
    )
    source = NS(
        id=uuid4(),
        coverage_status="partial",
        period_start=None,
        period_end=None,
        cutoff_at=None,
        currency="AUD",
        amount_basis="above_ea_supplement",
        source_kind="synthetic",
        source_name="Synthetic",
        source_reference="Ledger",
    )
    kind = (
        "external_obligation"
        if scenario == "other_obligation"
        else "retired_identifier"
        if scenario == "unrecognised_identifier"
        else "unknown"
    )
    payment = NS(
        id=uuid4(),
        source_name="Synthetic",
        source_payload={"payment_reference_type": kind},
        payment_reference="REF-A",
    )
    records = [
        NS(id=uuid4(), actual_payment_id=payment.id, outcome="imported", submitted_payload={})
    ]
    payments = [payment]
    if scenario == "empty_partial":
        records = []
        payments = []
    if scenario == "missing_conflict_payment":
        records[0].outcome = "conflict"
        payments = []
    scalars = [records]
    if records:
        scalars += [payments]
    scalars += [[]]
    if scenario == "other_obligation":
        scalars += [[NS(payment_reference="REF-A", case_id=99)]]
    if records:
        scalars += [[payment.id] if scenario == "legacy" else []]
    db.scalars.side_effect = scalars
    db.scalar.side_effect = [None, calc, source, 0]
    snapshot = NS(
        version=0 if scenario == "legacy" else 1,
        lines=[NS(case_id=12, amount=Decimal("100"))] if scenario == "unusable" else [],
        source=NS(usable=False, currency="AUD", amount_basis="above_ea_supplement"),
    )
    for name, value in {
        "related_payments": lambda *a: [],
        "referenced_payments": lambda *a: [],
        "lock_payments": MagicMock(),
        "_calculation_matches_case": lambda *a: True,
        "effective_payment": lambda db, p: p,
        "superseded_row": lambda *a: False,
        "payment_identity_conflicts": lambda *a: [],
        "append_event": MagicMock(),
        "_reconciliation_out": lambda db, r: r,
    }.items():
        monkeypatch.setattr(service, name, value)
    monkeypatch.setattr(service.case_queries, "get_case", lambda *a, **kw: case)
    monkeypatch.setattr(service.allocation_store, "read_snapshot", lambda *a: snapshot)
    data = NS(
        expected_case_version=1,
        calculation_result_id=4,
        source_import_id=source.id,
        expected_currency="AUD",
        reason="Compare all supplied evidence",
        model_dump=lambda **kw: {},
    )
    result = service.create_reconciliation(
        db, principal, 12, data, idempotency_key="synthetic-disposition", now=NOW
    )
    assert (
        result.match_status == expected and result.variance is None and result.actual_amount is None
    )
    links = list(db.add_all.call_args.args[0])
    assert all(isinstance(link, ReconciliationPayment) for link in links)
    if phrase:
        assert phrase in links[0].reason
    if expected == "unknown":
        assert all(link.disposition == "excluded" for link in links)
    db.commit.assert_called_once()
