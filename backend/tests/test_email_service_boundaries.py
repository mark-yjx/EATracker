"""Receipt races and extraction limits retain originals and never invent candidate rows."""

import hashlib
from datetime import UTC, datetime
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from sqlalchemy.exc import IntegrityError
from test_email_intake import RECIPIENT, receive  # noqa: F401
from test_email_intake import receiver as receiver

from app.core.errors import ApiError
from app.modules.email_intake import service
from app.modules.email_intake.schemas import CandidatePreviewIn, ExtractionCandidate, PreviewIn
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def principal():
    return Principal(uuid4(), uuid4(), frozenset({"operations"}))


def test_missing_received_part_does_not_return_a_different_messages_attachment():
    db = MagicMock()
    db.scalar.return_value = None
    with pytest.raises(ApiError) as error:
        service.part(db, uuid4(), uuid4())
    assert error.value.code == "NOT_FOUND"


def test_delivery_receipt_without_its_original_message_fails_closed(principal):
    db = MagicMock()
    db.scalar.side_effect = [NS(message_id=uuid4()), None]
    with pytest.raises(ApiError) as error:
        service.receive(db, principal, b"original", RECIPIENT, "receipt", NOW)
    assert error.value.code == "NOT_FOUND"
    db.rollback.assert_called_once()
    db.add.assert_not_called()


@pytest.mark.parametrize("recover", [False, True])
def test_receipt_unique_constraint_race_has_one_bounded_retry(principal, recover):
    db = MagicMock()
    conflict = IntegrityError("insert", {}, Exception("duplicate receipt"))
    if recover:
        original = NS(id=uuid4(), sha256=hashlib.sha256(b"original").hexdigest())
        db.scalar.side_effect = [conflict, NS(message_id=original.id), original]
        result = service.receive(db, principal, b"original", RECIPIENT, "receipt", NOW)
        assert result.message_id == original.id and result.duplicate
        db.commit.assert_called_once()
        db.rollback.assert_not_called()
    else:
        db.scalar.side_effect = conflict
        with pytest.raises(IntegrityError):
            service.receive(db, principal, b"original", RECIPIENT, "receipt", NOW)
        assert db.scalar.call_count == 2
        db.rollback.assert_called_once()
        db.commit.assert_not_called()
    db.add.assert_not_called()


def test_receiver_without_configured_identity_is_unavailable(receiver, runtime):
    runtime["app"].state.settings.email_intake_user_id = None
    response = receive(receiver)
    assert (
        response.status_code == 503 and response.json()["error"]["code"] == "RECEIVER_UNAVAILABLE"
    )


def test_attachment_preview_enforces_original_file_limit(principal, monkeypatch):
    db = MagicMock()
    part_id = uuid4()
    monkeypatch.setattr(service, "message", lambda *_: NS(id=uuid4()))
    monkeypatch.setattr(
        service,
        "part",
        lambda *_: NS(
            content=b"x" * (1024 * 1024 + 1), review_kind="csv", filename="oversized.csv"
        ),
    )
    with pytest.raises(ApiError) as error:
        service.preview(db, principal, uuid4(), PreviewIn(part_id=part_id), NOW)
    assert error.value.status == 413
    db.rollback.assert_called_once()
    db.add.assert_not_called()


def candidate(index=0):
    return ExtractionCandidate(
        id=str(index),
        part_id=uuid4(),
        classification="unknown",
        classification_reason="Needs human review",
        fields={},
    )


def test_extraction_caps_candidates_across_parts_and_preserves_manual_review_warning(
    principal, monkeypatch
):
    db = MagicMock()
    message_id = uuid4()
    db.scalars.return_value = [NS(), NS(), NS()]
    monkeypatch.setattr(
        service, "message", lambda *_: NS(id=message_id, sha256="a" * 64, issues=[])
    )
    extract = MagicMock(
        side_effect=[[candidate(i) for i in range(60)], [candidate(i) for i in range(60, 120)]]
    )
    monkeypatch.setattr(service.extractor, "extract_part", extract)
    monkeypatch.setattr(service, "add_matches", lambda *_: None)
    result = service.extraction(db, principal, message_id)
    assert len(result.candidates) == 100 and extract.call_count == 2
    assert any("Candidate limit reached" in s for s in result.issues)
    assert any("all original parts are retained" in s for s in result.issues)
    db.add.assert_not_called()


@pytest.mark.parametrize(
    "fault,code", [("missing", "CANDIDATE_NOT_FOUND"), ("oversized", "IMPORT_TOO_LARGE")]
)
def test_reviewed_candidate_preview_checks_source_identity_and_utf8_budget(
    principal, monkeypatch, fault, code
):
    db = MagicMock()
    item = candidate()
    monkeypatch.setattr(
        service,
        "extraction",
        lambda *_: NS(extraction_version="v1", source_sha256="a" * 64, candidates=[item]),
    )
    if fault == "oversized":
        monkeypatch.setattr(service, "MAX_FILE_BYTES", 32)
    data = CandidatePreviewIn(
        extraction_version="v1",
        source_sha256="a" * 64,
        rows=[
            {
                "candidate_id": "missing" if fault == "missing" else item.id,
                "classification": "expected_request",
                "values": {"description": "Reviewed text"},
            }
        ],
        review_note="Explicit human reclassification",
    )
    with pytest.raises(ApiError) as error:
        service.candidate_preview(db, principal, uuid4(), data, NOW)
    assert error.value.code == code
    db.rollback.assert_called_once()
    db.add.assert_not_called()
