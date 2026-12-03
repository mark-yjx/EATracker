"""Decimal commands and immutable source projections reject ambiguous or missing evidence."""

from datetime import UTC, datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.allocations import contracts, sources
from app.modules.payments import schemas, source_views
from app.modules.payments.models import ActualPayment, ActualPaymentImportRow


@pytest.mark.parametrize(
    "field,value",
    [
        ("external_row_id", " "),
        ("payment_reference", " "),
        ("currency", " "),
        ("amount", "not a decimal"),
        ("amount", "NaN"),
        ("amount", "1" * 101),
    ],
)
def test_actual_payment_rows_reject_blank_identifiers_and_nonfinite_money(field, value):
    with pytest.raises(ValidationError):
        schemas.ActualPaymentRowIn.model_validate({"external_row_id": "row", field: value})


def test_nullable_payment_fields_preserve_unknowns():
    row = schemas.ActualPaymentRowIn(
        external_row_id="  row  ", payment_reference=None, amount=None, currency=None, paid_at=None
    )
    assert row.external_row_id == "row"
    assert row.amount is None and row.payment_reference is None and row.currency is None


@pytest.mark.parametrize(
    "changes",
    [
        {"source_name": " "},
        {"source_reference": " "},
        {"currency": " "},
        {"period_start": "2026-11-14", "period_end": "2026-11-01"},
        {"cutoff_at": "2026-11-14T10:00:00"},
        {"coverage_status": "complete"},
    ],
)
def test_import_context_rejects_unverifiable_source_and_coverage(changes):
    payload = {
        "source_name": "Ledger",
        "source_reference": "November",
        "source_kind": "synthetic",
        "amount_basis": "unknown",
        "coverage_status": "unknown",
        "rows": [],
        **changes,
    }
    with pytest.raises(ValidationError):
        schemas.ActualPaymentImportIn.model_validate(payload)


def test_reconciliation_currency_must_be_explicit_but_reason_may_remain_unknown():
    payload = {
        "expected_case_version": 1,
        "calculation_result_id": 1,
        "expected_currency": " ",
        "source_import_id": uuid4(),
        "reason": None,
    }
    with pytest.raises(ValidationError, match="Expected currency"):
        schemas.ReconciliationCreate(**payload)
    payload["expected_currency"] = " AUD "
    assert schemas.ReconciliationCreate(**payload).reason is None
    assert schemas.ReconciliationCreate(**payload).expected_currency == "AUD"


def test_waiting_investigation_requires_finance_contact_and_review_requires_reason():
    with pytest.raises(ValidationError, match="finance_contact"):
        schemas.InvestigationCreate(
            submission_id="synthetic",
            expected_version=0,
            run_id=uuid4(),
            run_version=1,
            status="awaiting_payment",
            note="Contact payroll",
            evidence_reference="Approved email",
            finance_contact=None,
        )
    with pytest.raises(ValidationError, match="Explain this decision"):
        schemas.AllocationReviewOutcomeIn(
            expected_event_version=1, operation_id="synthetic", outcome="returned", reason=" "
        )


@pytest.mark.parametrize(
    "changes,expected",
    [
        ({"currency": "USD"}, "precision"),
        ({"reason": " "}, "proposed change"),
        ({"lines": [{"case_id": 1, "amount": "1.00", "attribution": " "}]}, "attribution"),
        (
            {
                "lines": [
                    {"case_id": 1, "amount": "1.00", "attribution": "Source"},
                    {"case_id": 1, "amount": "2.00", "attribution": "Repeated"},
                ]
            },
            "appears once",
        ),
    ],
)
def test_allocation_snapshot_requires_supported_precision_unique_cases_and_explanation(
    changes, expected
):
    with pytest.raises(ValidationError, match=expected):
        contracts.DraftContent(
            payment_id=uuid4(),
            source_token="0" * 64,
            allocation_version=1,
            **{"currency": "AUD", "reason": "Review allocation", "lines": [], **changes},
        )


@pytest.mark.parametrize(
    "fields,expected",
    [
        ({"unexpected": "value"}, "Unsupported draft field"),
        ({"reason": "x" * 65536}, "too large"),
        ({"lines": [{}] * 501}, "at most 500 rows"),
    ],
)
def test_unfinished_drafts_are_bounded_before_strict_submission_validation(fields, expected):
    with pytest.raises(ValidationError, match=expected):
        contracts.DraftPayload(payment_id=uuid4(), fields=fields)


@pytest.mark.parametrize(
    "value,expected",
    [
        (None, None),
        ("NaN", "NaN"),
        ("invalid", "invalid"),
        ("0.000", "0"),
        ("1.2300", "1.23"),
        ("42", "42"),
    ],
)
def test_semantic_money_tokens_preserve_invalid_values_and_normalize_exact_zeros(value, expected):
    assert sources._number(value) == expected


@pytest.mark.parametrize(
    "value,expected",
    [
        (None, None),
        ("unparseable", "unparseable"),
        ("2026-11-14T01:00:00", "2026-11-14T01:00:00+00:00"),
        (datetime(2026, 11, 14, 1, tzinfo=UTC), "2026-11-14T01:00:00+00:00"),
    ],
)
def test_semantic_time_tokens_preserve_unparseable_evidence(value, expected):
    assert sources._instant(value) == expected


def test_source_read_requires_the_original_import_even_when_later_deliveries_exist(monkeypatch):
    payment = ActualPayment(
        id=uuid4(),
        first_import_id=uuid4(),
        operations_team_id=uuid4(),
        source_name="Ledger",
        source_reference="November",
    )
    db = MagicMock()
    db.scalars.return_value = [SimpleNamespace(id=uuid4(), created_at=datetime.now(UTC))]
    db.execute.return_value = []
    db.get.return_value = None
    monkeypatch.setattr(sources, "effective_payment", lambda _db, value: value)
    monkeypatch.setattr(sources, "approved_source", lambda *_: None)
    with pytest.raises(ValueError, match="retain its original import"):
        sources.read_source(db, payment)


@pytest.mark.parametrize("missing", ["row", "batch"])
def test_approved_source_requires_retained_evidence(monkeypatch, missing):
    payment = ActualPayment(id=uuid4())
    db = MagicMock()
    monkeypatch.setattr(source_views, "approved_source", lambda *_: SimpleNamespace(row_id=uuid4()))
    db.get.side_effect = [None] if missing == "row" else [SimpleNamespace(import_id=uuid4()), None]
    with pytest.raises(ValueError, match="missing"):
        source_views.effective_payment(db, payment)
    db.add.assert_not_called()
    db.commit.assert_not_called()


def test_unlinked_source_row_is_not_superseded_and_missing_approved_batch_is_an_error(monkeypatch):
    db = MagicMock()
    row = ActualPaymentImportRow(actual_payment_id=None)
    assert source_views.superseded_row(db, row) is False
    row.actual_payment_id = uuid4()
    monkeypatch.setattr(
        source_views, "approved_source", lambda *_: SimpleNamespace(superseded_hashes=[])
    )
    db.get.return_value = None
    with pytest.raises(ValueError, match="batch is missing"):
        source_views.superseded_row(db, row)


def test_effective_projection_does_not_mutate_or_attach_original_payment(monkeypatch):
    original = ActualPayment(
        id=uuid4(), amount="10.00", currency="AUD", source_payload={"amount": "10.00"}
    )
    row = SimpleNamespace(
        import_id=uuid4(),
        submitted_payload={
            "amount": "12.00",
            "paid_at": None,
            "currency": None,
            "payment_reference": "R2",
        },
        submitted_sha256="a" * 64,
    )
    db = MagicMock()
    db.get.side_effect = [row, SimpleNamespace(currency="AUD", amount_basis="total_pay")]
    monkeypatch.setattr(source_views, "approved_source", lambda *_: SimpleNamespace(row_id=uuid4()))
    result = source_views.effective_payment(db, original)
    assert result is not original and result.amount == "12.00" and result.currency == "AUD"
    assert original.amount == "10.00" and original.source_payload == {"amount": "10.00"}
    assert Decimal(result.amount) - Decimal(original.amount) == Decimal("2.00")
    db.add.assert_not_called()
    db.commit.assert_not_called()
