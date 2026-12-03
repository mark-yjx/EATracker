"""Historic payment records stay visible without inventing valid ledger or calculation evidence."""

from datetime import UTC, datetime
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from test_actual_payment_imports_api import payload
from test_client_feedback import comparison
from test_email_extraction import preview_input, received_extraction
from test_email_extraction import receiver as receiver  # noqa: F401
from test_payment_intake import confirm, csv_bytes, ok, preview

from app.core.errors import ApiError
from app.modules.calculations.models import CalculationResult
from app.modules.payments import service
from app.modules.payments.models import (
    ActualPaymentImport,
    ActualPaymentImportRow,
    CaseReconciliationRun,
    ReconciliationPayment,
)
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.mark.parametrize("kind", ["internal_payment_id", "external_obligation"])
def test_legacy_transaction_conflict_keeps_original_identifier_basis(ops_a, kind):
    source = payload(row_id="TX-legacy")
    source["rows"][0]["payment_reference_type"] = kind
    original = ops_a.post(
        "/api/actual-payment-imports", headers={"Idempotency-Key": str(uuid4())}, json=source
    )
    assert original.status_code == 201, original.text
    header = (
        "Transaction ID,Internal Payment ID,Amount,Currency,Payment Date"
        if kind == "internal_payment_id"
        else "Transaction ID,Payment Reference,Amount,Currency,Payment Date"
    )
    batch = ok(
        preview(
            ops_a,
            csv_bytes("TX-legacy,PAY-TEST-001,101.00,AUD,2026-10-20", header=header),
            source_name="synthetic-payments-v1",
            source_context="demo-cycle-2026-10",
        )
    )
    assert batch["rows"][0]["status"] == "source_conflict"
    done = ok(confirm(ops_a, batch, rows=[batch["rows"][0]["row_id"]]), 200)
    assert done["rows"][0]["decision"] == "conflict"
    assert done["rows"][0]["match_payment_id"] == original.json()["rows"][0]["actual_payment"]["id"]


def test_reviewed_email_preview_discloses_actual_identifier_whitespace_normalization(
    receiver, ops_a
):
    extracted, _ = received_extraction(receiver, ops_a)
    data = preview_input(extracted)
    data["rows"][0]["values"]["payment_reference"] = "  Req-Body.a  "
    response = ops_a.post(
        f"/api/email-intake/{extracted['message_id']}/candidate-previews", json=data
    )
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["batch"]["rows"][0]["values"]["payment_reference"] == "Req-Body.a"
    assert any("Payment Reference" in issue for issue in result["issues"])


def test_import_read_keeps_rows_with_absent_payment_or_missing_snapshot():
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    batch = ActualPaymentImport(
        id=uuid4(),
        operations_team_id=principal.operations_team_id,
        source_name="Synthetic",
        source_reference="Ledger",
        source_kind="synthetic",
        amount_basis="unknown",
        coverage_status="unknown",
        created_by_user_id=principal.user_id,
        created_at=NOW,
    )
    records = [
        ActualPaymentImportRow(
            row_number=1, actual_payment_id=None, outcome="conflict", submitted_payload={}
        ),
        ActualPaymentImportRow(
            row_number=2, actual_payment_id=uuid4(), outcome="conflict", submitted_payload={}
        ),
    ]
    db.scalars.side_effect = [records, []]
    result = service._import_out(db, principal, batch)
    assert len(result.rows) == 2 and all(
        row.allocation_progress is None and row.actual_payment is None for row in result.rows
    )


@pytest.mark.parametrize(
    "problem", ["bad_ledger_version", "unknown_expected", "invalid_calculation", "missing_source"]
)
def test_retained_reconciliation_read_exposes_invalid_historical_basis(
    ops_a, runtime, monkeypatch, problem
):
    case, created, _, _ = comparison(ops_a, runtime)
    with runtime["factory"]() as db:
        run = db.get(CaseReconciliationRun, UUID(created["id"]))
        principal = Principal(
            runtime["users"]["ops-a"], run.operations_team_id, frozenset({"operations"})
        )
        # Isolated read fixture: changes are deliberately rolled back, never written as history.
        if problem == "unknown_expected":
            run.expected_amount = None
        if problem == "invalid_calculation":
            db.get(CalculationResult, run.calculation_result_id).validation_status = "invalid"
        if problem == "bad_ledger_version":
            link = db.scalar(
                select(ReconciliationPayment).where(ReconciliationPayment.run_id == run.id)
            )
            link.reason = "allocation-snapshot:v2|not-an-integer|10.00|source"
        monkeypatch.setattr(service, "_run_is_stale", lambda *a: False)
        if problem == "missing_source":
            original_scalar = db.scalar

            def scalar(statement, *args, **kwargs):
                if statement.column_descriptions[0].get("entity") is ActualPaymentImport:
                    return None
                return original_scalar(statement, *args, **kwargs)

            monkeypatch.setattr(db, "scalar", scalar)
        with db.no_autoflush:
            if problem == "missing_source":
                with pytest.raises(ApiError) as error:
                    service.get_reconciliation(
                        db, principal, case["id"], commit=False, include_workflow=False
                    )
                assert (
                    error.value.code == "NOT_FOUND" and "comparison source" in error.value.message
                )
            else:
                result = service.get_reconciliation(
                    db, principal, case["id"], commit=False, include_workflow=False
                )
                if problem == "bad_ledger_version":
                    out = service._reconciliation_out(db, run)
                    assert out.allocation_versions == {}
                    assert result.snapshot.sources[0].allocation_version is None
                else:
                    code = (
                        "EXPECTED_AMOUNT_UNKNOWN"
                        if problem == "unknown_expected"
                        else "CALCULATION_REVIEW_REQUIRED"
                    )
                    assert any(f.id == code and f.blocking for f in result.snapshot.findings)
        db.rollback()
