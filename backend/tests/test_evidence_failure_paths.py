"""Private evidence validation and concurrent upload recovery preserve immutable bytes."""

import hashlib
import io
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject, NumberObject
from sqlalchemy.exc import IntegrityError

from app.core.errors import ApiError
from app.modules.evidence import service
from app.modules.evidence.models import CaseEvidence
from app.security.principal import Principal


def pdf(*, pages=1, encrypted=False):
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=72, height=72)
    if encrypted:
        writer.encrypt("synthetic-only")
    buffer = io.BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


@pytest.mark.parametrize(
    "filename,content",
    [
        ("wrong.png", b"%PDF-1.7\n%%EOF"),
        ("truncated.pdf", b"%PDF-1.7"),
        ("encrypted.pdf", pdf(encrypted=True)),
        ("empty.pdf", pdf(pages=0)),
        ("too-many-pages.pdf", pdf(pages=201)),
    ],
)
def test_invalid_pdf_shape_is_rejected_before_evidence_storage(filename, content):
    with pytest.raises(ApiError) as error:
        service.validate_file(filename, "application/pdf", content)
    assert error.value.code == "INVALID_EVIDENCE_FILE"


@pytest.mark.parametrize("action", ["/JavaScript", "/Launch", "/Rendition", "/ImportData"])
def test_pdf_action_subtypes_cannot_be_embedded_in_private_attachments(action):
    root = DictionaryObject({NameObject("/S"): NameObject(action)})
    with pytest.raises(ApiError):
        service._check_pdf_objects(root)


def test_pdf_object_walk_has_a_fixed_budget():
    root = ArrayObject([NumberObject(0)] * 30_000)
    with pytest.raises(ApiError):
        service._check_pdf_objects(root)


def test_unsupported_image_format_is_rejected_even_with_a_png_filename():
    image = Image.new("RGB", (2, 2))
    output = io.BytesIO()
    image.save(output, format="GIF")
    with pytest.raises(ApiError):
        service.validate_file("not-png.png", "image/png", output.getvalue())


def test_image_pixel_limit_is_checked_before_decoding_pixels(monkeypatch):
    context = MagicMock()
    picture = context.__enter__.return_value
    picture.format = "PNG"
    picture.width = 5000
    picture.height = 5000
    monkeypatch.setattr(service.Image, "open", lambda *_: context)
    with pytest.raises(ApiError):
        service.validate_file("huge.png", "image/png", b"synthetic header")
    picture.verify.assert_not_called()
    picture.load.assert_not_called()


@pytest.mark.parametrize("found", [True, False])
def test_concurrent_duplicate_upload_recovers_only_the_existing_case_scoped_hash(
    monkeypatch, found
):
    now = datetime(2026, 11, 14, tzinfo=UTC)
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    content = b"synthetic validated bytes"
    existing = CaseEvidence(
        id=uuid4(),
        case_id=12,
        operations_team_id=principal.operations_team_id,
        version=1,
        filename="original.png",
        media_type="image/png",
        size_bytes=len(content),
        sha256=hashlib.sha256(content).hexdigest(),
        uploaded_by_user_id=principal.user_id,
        uploaded_at=now,
        content=content,
    )
    db = MagicMock()
    db.scalar.side_effect = [None, existing if found else None]
    failure = IntegrityError("insert duplicate", {}, Exception("synthetic collision"))
    db.flush.side_effect = failure
    monkeypatch.setattr(
        service,
        "authorized_case",
        lambda *_: SimpleNamespace(id=12, operations_team_id=principal.operations_team_id),
    )
    monkeypatch.setattr(service, "validate_file", lambda *_: ("retry.png", "image/png"))
    monkeypatch.setattr(
        service,
        "AccountReader",
        lambda *_: SimpleNamespace(
            display_names=lambda _: {principal.user_id: "Synthetic operator"}
        ),
    )
    audit = MagicMock()
    monkeypatch.setattr(service.audit, "append_event", audit)
    if found:
        result = service.upload(db, principal, 12, "retry.png", "image/png", content, now)
        assert result.id == existing.id and result.filename == "original.png"
        assert result.sha256 == existing.sha256
        db.commit.assert_called_once()
    else:
        with pytest.raises(IntegrityError) as error:
            service.upload(db, principal, 12, "retry.png", "image/png", content, now)
        assert error.value is failure
        db.commit.assert_not_called()
    assert db.rollback.called
    audit.assert_not_called()


@pytest.mark.parametrize("ids", [[uuid4()] * 2, [uuid4() for _ in range(11)]])
def test_duplicate_and_over_limit_evidence_selections_are_rejected_before_query(ids):
    db = MagicMock()
    with pytest.raises(ApiError) as error:
        service.bind_evidence(db, Principal(uuid4(), uuid4(), frozenset({"operations"})), 12, ids)
    assert error.value.code == "INVALID_EVIDENCE_SELECTION"
    db.scalars.assert_not_called()
