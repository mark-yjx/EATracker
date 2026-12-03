"""Boundary contracts reject ambiguous source data before a persistent write."""

from base64 import b64encode
from datetime import UTC, date, datetime
from decimal import Decimal
from unittest.mock import Mock
from uuid import uuid4

import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app.core.config import _validate_store
from app.core.deadlines import parse_deadline
from app.core.errors import ApiError
from app.core.resolution_text import validate_note
from app.db.migrations import sqlite_migration_transaction
from app.modules.allocations.contracts import AllocationLine, SourceSnapshot
from app.modules.allocations.invariants import is_correction, require_balance
from app.modules.allocations.locking import begin_write
from app.modules.audit.service import _scope
from app.modules.email_intake import schemas as email
from app.modules.file_comparison import matching
from app.modules.file_comparison.schemas import Compare, ManualGroup, ReviewedFile, ReviewedRow
from app.modules.imports.template import RawCell, RawRecord
from app.modules.payment_intake import inspection, template
from app.modules.payment_intake import schemas as payment
from app.modules.payroll.schemas import CycleValues
from app.modules.review_policy.schemas import ReviewPolicyOut
from app.modules.review_policy.service import list_policy_history
from app.security.principal import Principal


def test_legacy_date_deadline_is_the_end_of_that_sydney_day():
    assert parse_deadline(date(2026, 11, 13)) == datetime(2026, 11, 13, 12, 59, tzinfo=UTC)


def test_embedded_null_notes_are_rejected_even_without_markdown():
    with pytest.raises(ValueError, match="null characters"):
        validate_note("before\x00after", "plain")


@pytest.mark.parametrize("bucket,region", [(None, "ap-southeast-2"), ("evidence", None)])
def test_object_store_requires_both_bucket_and_region(bucket, region):
    with pytest.raises(ValueError, match="explicit bucket and region"):
        _validate_store(
            "Evidence", "s3", None, bucket, region, (SecretStr("synthetic"),) * 3, set()
        )


def test_sqlite_migrations_refuse_a_connection_without_foreign_key_enforcement():
    engine = create_engine("sqlite://")
    with (
        engine.connect() as connection,
        pytest.raises(RuntimeError, match="foreign-key enforcement"),
    ):
        with sqlite_migration_transaction(connection):
            pytest.fail("Unsafe migration was allowed to begin")
    engine.dispose()


def test_sqlite_allocation_lock_begins_a_real_transaction_and_is_repeatable():
    engine = create_engine("sqlite://")
    with Session(engine) as db:
        raw = db.connection().connection.driver_connection
        assert not raw.in_transaction
        begin_write(db)
        assert raw.in_transaction
        begin_write(db)
        db.execute(text("CREATE TABLE synthetic_test (value INTEGER)"))
        db.rollback()
        assert not raw.in_transaction
    engine.dispose()


def test_allocation_currency_mismatch_and_unparseable_correction_never_pass_silently():
    source = SourceSnapshot(
        payment_id=uuid4(),
        semantic_token="token",
        amount=Decimal("10.00"),
        currency="USD",
        amount_basis="total_pay",
        usable=True,
        issues=(),
    )
    with pytest.raises(ApiError) as caught:
        require_balance(source, "AUD", [])
    assert caught.value.code == "ALLOCATION_CURRENCY_CONFLICT"
    line = AllocationLine(case_id=1, amount="5.00", attribution="Verified source")
    assert is_correction(
        [line], [{"case_id": 1, "amount": "not a decimal", "attribution": line.attribution}]
    )


@pytest.mark.parametrize(
    "kind,team",
    [
        ("review_policy", uuid4()),
        ("late_policy", uuid4()),
        ("ps_policy", uuid4()),
        ("payment_import", None),
        ("reconciliation", None),
        ("allocation", None),
    ],
)
def test_audit_scope_never_accepts_untrusted_team_context(kind, team):
    principal = Principal(uuid4(), uuid4(), frozenset({"account_admin", "operations"}))
    with pytest.raises(ValueError, match="team"):
        _scope(principal, kind, team)


@pytest.mark.parametrize("payload", [{}, {"part_id": str(uuid4()), "review_note": "Only a note"}])
def test_email_preview_requires_an_attachment_or_reviewed_csv(payload):
    with pytest.raises(ValidationError, match="Choose a CSV/XLSX"):
        email.PreviewIn(**payload)


def test_candidate_review_rejects_overlong_values_blank_rationale_and_repeated_candidates():
    with pytest.raises(ValidationError, match="at most 5000"):
        email.ReviewedCandidateIn(
            candidate_id="row-1", classification="expected_request", values={"subject": "x" * 5001}
        )
    row = email.ReviewedCandidateIn(
        candidate_id="row-1",
        classification="expected_request",
        values={"subject": "Synthetic request"},
    )
    payload = {
        "extraction_version": "v1",
        "source_sha256": "a" * 64,
        "rows": [row],
        "review_note": " ",
    }
    with pytest.raises(ValidationError, match="Explain the classification"):
        email.CandidatePreviewIn(**payload)
    with pytest.raises(ValidationError, match="only once"):
        email.CandidatePreviewIn(**{**payload, "rows": [row, row], "review_note": "Reviewed"})


def test_payment_source_rejects_blank_metadata_naive_cutoff_unknown_fields_and_invalid_base64():
    base = {
        "source_name": "Source",
        "source_context": "Ledger",
        "source_kind": "synthetic",
        "amount_basis": "total_pay",
        "coverage_status": "complete",
        "file_name": "source.csv",
        "file_format": "csv",
        "content_base64": "YQ==",
    }
    with pytest.raises(ValidationError, match="Must not be blank"):
        payment.FilePreviewIn(**{**base, "source_name": " "})
    with pytest.raises(ValidationError, match="include a timezone"):
        payment.FilePreviewIn(**base, cutoff_at=datetime(2026, 11, 13))
    with pytest.raises(ValidationError, match="Unsupported fields: unexpected"):
        payment.ReviewedCandidateIn(candidate_id="row", values={"unexpected": "value"})
    with pytest.raises(ValueError, match="not valid base64"):
        payment.FileUploadIn(
            file_name="file.csv", file_format="csv", content_base64="%%%"
        ).content()


def test_payment_completion_flag_requires_final_or_instalment():
    row = template.interpret(
        RawRecord(2, "CSV row 2", {"amount": RawCell("1.00"), "completion": RawCell("maybe")}),
        default_currency="AUD",
    )
    assert row.errors["completion"] == "Enter final or instalment, or leave it blank."


def test_payment_file_inspection_does_not_assume_shared_period_when_a_row_omits_it():
    data = payment.FileUploadIn(
        file_name="source.csv",
        file_format="csv",
        content_base64=b64encode(
            b"Amount,Payment Date,Currency,Period Start\n"
            b"1.00,2026-11-13,AUD,2026-11-01\n2.00,2026-11-13,AUD,\n"
        ).decode(),
    )
    db = Mock()
    db.execute.return_value.all.return_value = []
    result = inspection.inspect_file(
        db, Principal(uuid4(), uuid4(), frozenset({"operations"})), data
    )
    assert result.row_count == 2
    assert "period_start" not in result.detected
    assert "missing from some rows" in result.needs_review["period_start"]


@pytest.mark.parametrize(
    "change", [{"period_end": date(2026, 10, 1)}, {"pay_date": date(2026, 11, 12)}]
)
def test_payroll_cycle_dates_cannot_reverse_period_or_precede_sydney_cutoff(change):
    values = {
        "label": "Synthetic cycle",
        "period_start": date(2026, 11, 1),
        "period_end": date(2026, 11, 14),
        "cutoff": datetime(2026, 11, 13, 1, tzinfo=UTC),
        "pay_date": date(2026, 11, 15),
        "source": "Synthetic authority",
        **change,
    }
    with pytest.raises(ValidationError, match="Period end must follow"):
        CycleValues(**values)


def test_legacy_naive_review_policy_timestamp_serializes_as_explicit_utc():
    result = ReviewPolicyOut(
        version=1,
        confirmed=False,
        amount_basis=None,
        currency=None,
        threshold=None,
        boundary=None,
        permissions={"can_edit": False},
        updated_at=datetime(2026, 11, 13),
        updated_by=None,
        audit_reference=None,
    )
    assert result.model_dump(mode="json")["updated_at"] == "2026-11-13T00:00:00.000000Z"


@pytest.mark.parametrize("limit,offset", [(0, 0), (201, 0), (100, -1)])
def test_policy_history_pagination_is_validated_before_query(limit, offset):
    db = Mock()
    with pytest.raises(ValueError, match="pagination"):
        list_policy_history(
            db, Principal(uuid4(), None, frozenset({"account_admin"})), limit=limit, offset=offset
        )
    db.scalars.assert_not_called()


@pytest.mark.parametrize(
    "module,function",
    [
        ("payments", "verify_payment_runtime"),
        ("review_policy", "verify_policy_runtime"),
        ("policy_evidence", "verify_evidence_runtime"),
    ],
)
def test_runtime_privilege_verification_requires_real_postgresql(module, function):
    from importlib import import_module

    connection = Mock()
    connection.dialect.name = "sqlite"
    with pytest.raises(ValueError, match="PostgreSQL"):
        getattr(import_module(f"app.modules.{module}.permissions"), function)(connection)
    connection.execute.assert_not_called()


def compared_file():
    return ReviewedFile(
        file_name="synthetic.csv",
        sha256="a" * 64,
        reviewed=True,
        rows=[
            ReviewedRow(
                id="row-1",
                location="CSV row 2",
                amount_scope="payment",
                values={
                    "payment_id": "P1",
                    "amount": "(10.00)",
                    "currency": "AUD",
                    "amount_basis": "total_pay",
                },
            )
        ],
    )


def test_parenthesized_negative_amount_is_compared_as_a_negative_decimal():
    result = matching.compare(
        Compare(expected=compared_file(), actual=compared_file(), match_fields=["payment_id"])
    )
    assert result.rows[0].expected_amount == "-10.00"
    assert result.rows[0].difference == "0.00"


@pytest.mark.parametrize("invalid", ["duplicate_rows", "duplicate_fields", "blank_reason"])
def test_comparison_rejects_ambiguous_row_identity_matching_keys_and_manual_rationale(invalid):
    data = Compare(expected=compared_file(), actual=compared_file(), match_fields=["payment_id"])
    if invalid == "duplicate_rows":
        data.expected.rows.append(data.expected.rows[0])
    elif invalid == "duplicate_fields":
        data.match_fields.append("payment_id")
    else:
        data.manual_groups = [ManualGroup(expected_ids=["row-1"], actual_ids=["row-1"], reason=" ")]
    with pytest.raises(ApiError) as caught:
        matching.compare(data)
    assert caught.value.code == "FILE_COMPARISON_INVALID"
