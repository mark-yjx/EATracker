"""Payment previews reject stale, ambiguous and malformed retained evidence."""

import base64
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from test_payment_intake import ROWS, confirm, csv_bytes, ok, preview

from app.core.errors import ApiError
from app.modules.payment_intake import service
from app.modules.payment_intake.models import PaymentIntakeBatch, PaymentIntakeRow
from app.modules.payment_intake.schemas import (
    EmailPreviewIn,
    FilePreviewIn,
    FileUploadIn,
    PaymentConfirmIn,
)
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def principal():
    return Principal(uuid4(), uuid4(), frozenset({"operations"}))


def test_legacy_extra_fields_do_not_invent_a_business_conflict():
    assert service._same({"retired_metadata": "old", "amount": "12.00"}, {"amount": "12"})


@pytest.mark.parametrize("values", [{}, {"amount": "5"}, {"payment_date": "2026-11-14"}])
def test_similarity_requires_both_date_and_amount(values):
    db = MagicMock()
    assert service._similar_payments(db, uuid4(), NS(values=values)) == []
    db.scalars.assert_not_called()


def test_similarity_uses_effective_currency_date_amount_and_known_employee(monkeypatch):
    def payment(**overrides):
        return NS(
            currency="AUD",
            paid_at=NOW,
            amount="5",
            source_payload={"business": {"recipient_zid": "z1234567"}},
            **overrides,
        )

    valid = payment()
    invalid = []
    for attr, value in [
        ("currency", "USD"),
        ("paid_at", NOW - timedelta(days=2)),
        ("amount", None),
        ("amount", "6"),
        ("source_payload", {"business": {"recipient_zid": "z7654321"}}),
    ]:
        item = payment()
        setattr(item, attr, value)
        invalid.append(item)
    db = MagicMock()
    db.scalars.return_value = [*invalid, valid]
    monkeypatch.setattr(service, "effective_payment", lambda _db, p: p)
    assert service._similar_payments(
        db,
        uuid4(),
        NS(
            values={
                "currency": "AUD",
                "payment_date": "2026-11-14",
                "amount": "5",
                "recipient_zid": "z1234567",
            }
        ),
    ) == [valid]


def test_ambiguous_legacy_and_current_transaction_ids_are_never_importable():
    db = MagicMock()
    db.scalars.return_value = [NS(id=uuid4()), NS(id=uuid4())]
    row = PaymentIntakeRow(
        id=uuid4(),
        row_number=1,
        errors={},
        external_row_id="TX-1",
        reliable_identity=True,
        values={"transaction_id": "TX-1"},
    )
    service._classify(
        db, NS(operations_team_id=uuid4(), source_name="Synthetic", source_context="Ledger"), [row]
    )
    assert row.status == "invalid" and "Both legacy and current" in row.errors["transaction_id"]
    assert row.match_payment_id is None


def test_case_matching_hides_archived_cases_from_operations(principal, monkeypatch):
    db = MagicMock()
    db.execute.return_value = [(NS(deprecated_at=NOW), "REF")]
    monkeypatch.setattr(service.case_queries, "can_view_deprecated", lambda _: False)
    assert (
        service._case_matches(
            db, principal, principal.operations_team_id, {"payment_reference": "REF"}
        )
        == []
    )


@pytest.mark.parametrize(
    "count,code", [(0, "PAYMENT_FILE_INVALID"), (501, "PAYMENT_FILE_TOO_LARGE")]
)
def test_store_enforces_row_limits_before_creating_a_batch(principal, count, code):
    db = MagicMock()
    with pytest.raises(ApiError) as error:
        service._store(
            db,
            principal,
            None,
            [None] * count,
            file_name="synthetic.csv",
            file_format="csv",
            source_sha256="a" * 64,
            seed="file",
            now=NOW,
        )
    assert error.value.code == code
    db.add.assert_not_called()


@pytest.mark.parametrize(
    "content,code",
    [
        ("!", "PAYMENT_FILE_INVALID"),
        (base64.b64encode(b"x" * (1024 * 1024 + 1)).decode(), "PAYMENT_FILE_TOO_LARGE"),
    ],
)
def test_file_content_limits_are_checked_beneath_http_validation(content, code):
    with pytest.raises(ApiError) as error:
        service._read(
            FileUploadIn(file_name="synthetic.csv", file_format="csv", content_base64=content)
        )
    assert error.value.code == code


def test_preview_transaction_rolls_back_if_storage_fails(principal, monkeypatch):
    data = FilePreviewIn(
        source_name="Synthetic",
        source_context="Ledger",
        source_kind="synthetic",
        amount_basis="above_ea_supplement",
        coverage_status="partial",
        file_name="synthetic.csv",
        file_format="csv",
        content_base64=base64.b64encode(csv_bytes(*ROWS)).decode(),
    )
    db = MagicMock()
    monkeypatch.setattr(
        service, "_store", MagicMock(side_effect=RuntimeError("storage unavailable"))
    )
    with pytest.raises(RuntimeError, match="storage unavailable"):
        service.preview_file(db, principal, data, now=NOW)
    db.rollback.assert_called_once()
    db.commit.assert_not_called()


@pytest.mark.parametrize(
    "fault,code",
    [
        ("version", "EXTRACTION_CHANGED"),
        ("hash", "EXTRACTION_CHANGED"),
        ("candidate", "CANDIDATE_NOT_FOUND"),
    ],
)
def test_email_preview_requires_same_extraction_and_actual_candidate(
    principal, monkeypatch, fault, code
):
    db = MagicMock()
    source = NS(extraction_version="v1", source_sha256="a" * 64, candidates=[])
    monkeypatch.setattr(service.email_intake, "extraction", lambda *_: source)
    data = EmailPreviewIn(
        source_name="Synthetic",
        source_context="Ledger",
        source_kind="synthetic",
        amount_basis="above_ea_supplement",
        coverage_status="partial",
        source_sha256=("b" if fault == "hash" else "a") * 64,
        extraction_version="v2" if fault == "version" else "v1",
        rows=[{"candidate_id": "missing", "values": {}}],
        review_note="Checked source",
    )
    with pytest.raises(ApiError) as error:
        service.preview_email(db, principal, uuid4(), data, now=NOW)
    assert error.value.code == code
    db.rollback.assert_called_once()
    db.add.assert_not_called()


@pytest.mark.parametrize(
    "fault,code",
    [
        ("disappeared", "NOT_FOUND"),
        ("expired", "PAYMENT_PREVIEW_EXPIRED"),
        ("empty", "PAYMENT_SELECTION_INVALID"),
        ("foreign_row", "PAYMENT_SELECTION_INVALID"),
        ("unselected_keep", "PAYMENT_SELECTION_INVALID"),
        ("invalid_row", "PAYMENT_SELECTION_INVALID"),
        ("unnecessary_keep", "PAYMENT_SELECTION_INVALID"),
    ],
)
def test_confirmation_guards_run_again_under_lock(principal, monkeypatch, fault, code):
    db = MagicMock()
    row = PaymentIntakeRow(
        id=uuid4(),
        status="invalid" if fault == "invalid_row" else "new",
        match_payment_id=None,
        similar_payment_ids=[],
        similar_row_numbers=[],
        external_row_id="TX",
        provenance={"reviewed_classification": "fixed"},
        values={},
        location="row 1",
    )
    batch = NS(
        id=uuid4(),
        source_name="Synthetic",
        status="previewed",
        expires_at=NOW - timedelta(seconds=1) if fault == "expired" else NOW + timedelta(hours=1),
    )
    for name in ["begin_write", "lock_keys"]:
        monkeypatch.setattr(service, name, MagicMock())
    monkeypatch.setattr(service, "_load", lambda *_: batch)
    monkeypatch.setattr(service, "_rows", lambda *_: [row])
    monkeypatch.setattr(service, "_classify", lambda *_: None)
    monkeypatch.setattr(service, "_classification_token", lambda *_: "fixed")
    monkeypatch.setattr(service, "_case_matches", lambda *_: [])
    db.scalar.return_value = None if fault == "disappeared" else batch
    selected = [] if fault == "empty" else [uuid4() if fault == "foreign_row" else row.id]
    keep = (
        [uuid4()] if fault == "unselected_keep" else [row.id] if fault == "unnecessary_keep" else []
    )
    with pytest.raises(ApiError) as error:
        service.confirm(
            db,
            principal,
            batch.id,
            PaymentConfirmIn(selected_row_ids=selected, keep_separate_row_ids=keep),
            now=NOW,
        )
    assert error.value.code == code
    db.rollback.assert_called_once()
    db.add.assert_not_called()


def test_reading_expired_preview_retains_rows_without_allowing_confirmation(ops_a, runtime):
    batch = ok(preview(ops_a, csv_bytes(*ROWS)))
    from uuid import UUID

    with runtime["factory"]() as db:
        stored = db.get(PaymentIntakeBatch, UUID(batch["id"]))
        stored.expires_at = datetime(2000, 1, 1, tzinfo=UTC)
        db.commit()
    result = ok(ops_a.get(f"/api/payment-intake/{batch['id']}"), 200)
    assert result["status"] == "expired" and result["rows"] == batch["rows"]
    assert confirm(ops_a, batch).json()["error"]["code"] == "PAYMENT_PREVIEW_EXPIRED"
