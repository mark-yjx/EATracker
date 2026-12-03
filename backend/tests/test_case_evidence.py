"""Real authenticated file uploads, immutable records and case history."""

import hashlib
import io
import json

import pytest
from case_helpers import create, fetch, history
from PIL import Image
from pypdf import PdfWriter
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError

from app.modules.evidence.models import CaseEvidence
from app.modules.evidence.service import MAX_FILE_BYTES


def image_bytes(format="PNG", color="white"):
    output = io.BytesIO()
    Image.new("RGB", (3, 3), color).save(output, format=format)
    return output.getvalue()


def pdf_bytes(*, javascript=False):
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    if javascript:
        writer.add_js("app.alert('rejected');")
    output = io.BytesIO()
    writer.write(output)
    return output.getvalue()


def upload(api, case, content=None, *, filename="evidence.png", media_type="image/png"):
    return api.post(
        f"/api/cases/{case['id']}/evidence",
        params={"filename": filename},
        headers={"Content-Type": media_type},
        content=image_bytes() if content is None else content,
    )


def test_upload_download_preview_metadata_and_case_history(ops_a, ops_b, runtime):
    case = create(ops_a).json()
    runtime["clock"].advance(1)
    content = image_bytes()
    uploaded = upload(ops_a, case, content)
    assert uploaded.status_code == 201, uploaded.text
    metadata = uploaded.json()
    assert metadata["version"] == 1
    assert metadata["sha256"] == hashlib.sha256(content).hexdigest()
    assert metadata["size_bytes"] == len(content)
    assert metadata["uploaded_by_name"] == "ops-a"
    assert metadata["uploaded_at"].endswith("Z")
    assert "content" not in metadata
    url = f"/api/cases/{case['id']}/evidence"
    assert ops_b.get(url).json() == [metadata]
    for suffix, disposition in (("content", "inline"), ("preview", "inline")):
        response = ops_b.get(f"{url}/{metadata['id']}/{suffix}")
        assert response.status_code == 200
        assert response.content == content
        assert response.headers["content-type"] == "image/png"
        assert response.headers["content-disposition"].startswith(disposition)
        assert response.headers["x-content-type-options"] == "nosniff"
        assert "no-store" in response.headers["cache-control"]
    assert fetch(ops_a, case["id"])["version"] == case["version"]
    event = history(ops_a, case["id"])[0]
    assert event["event_type"] == "case.evidence_uploaded"
    assert event["details"]["evidence_sha256"] == metadata["sha256"]
    assert "content" not in json.dumps(event)
    with runtime["factory"]() as db:
        row = db.scalar(select(CaseEvidence))
        assert "content" not in row.__dict__  # Lists don't pull binary blobs into memory.


def test_upload_retries_reuse_immutable_case_hash(ops_a, ops_b):
    case = create(ops_a).json()
    first = upload(ops_a, case).json()
    retried = upload(ops_b, case, filename="renamed.png")
    assert retried.status_code == 201
    assert retried.json() == first
    assert len(ops_a.get(f"/api/cases/{case['id']}/evidence").json()) == 1
    assert len(history(ops_a, case["id"])) == 2
    changed = upload(ops_a, case, image_bytes(color="black"))
    assert changed.json()["id"] != first["id"]
    assert changed.json()["version"] == 1


def test_evidence_is_case_team_scoped_and_requires_csrf(ops_a, foreign_ops, client):
    case = create(ops_a).json()
    other = create(ops_a).json()
    metadata = upload(ops_a, case).json()
    url = f"/api/cases/{case['id']}/evidence"
    assert client.get(url).status_code == 401
    assert foreign_ops.get(url).status_code == 404
    assert upload(foreign_ops, case).status_code == 404
    assert (
        ops_a.client.post(url, params={"filename": "x.png"}, content=image_bytes()).status_code
        == 403
    )
    for suffix in ("content", "preview"):
        assert foreign_ops.get(f"{url}/{metadata['id']}/{suffix}").status_code == 404
        wrong_case = f"/api/cases/{other['id']}/evidence/{metadata['id']}/{suffix}"
        assert ops_a.get(wrong_case).status_code == 404


@pytest.mark.parametrize(
    ("content", "filename", "media_type"),
    [
        (b"", "empty.png", "image/png"),
        (b"<svg onload='alert(1)'/>", "image.svg", "image/svg+xml"),
        (b"<html>fake png</html>", "image.png", "image/png"),
        (b"%PDF-1.7\nnot a pdf\n%%EOF", "bad.pdf", "application/pdf"),
        (image_bytes(), "image.html", "image/png"),
        (image_bytes(), "image.jpg", "image/jpeg"),
        (image_bytes(), "image.png", "text/html"),
        (image_bytes(), "header\r\ninjection.png", "image/png"),
        (image_bytes()[:40], "truncated.png", "image/png"),
        (pdf_bytes(javascript=True), "script.pdf", "application/pdf"),
    ],
    ids=[
        "empty-file",
        "svg-upload",
        "fake-png",
        "invalid-pdf",
        "html-extension-mismatch",
        "jpeg-extension-mismatch",
        "html-media-type-mismatch",
        "header-injection",
        "truncated-image",
        "active-pdf",
    ],
)
def test_invalid_or_active_files_leave_no_attachment_or_audit(ops_a, content, filename, media_type):
    case = create(ops_a).json()
    response = upload(ops_a, case, content, filename=filename, media_type=media_type)
    assert response.status_code == 422, response.text
    assert ops_a.get(f"/api/cases/{case['id']}/evidence").json() == []
    assert len(history(ops_a, case["id"])) == 1


def test_oversized_upload_rejected_before_storage(ops_a):
    case = create(ops_a).json()
    response = upload(ops_a, case, b"x" * (MAX_FILE_BYTES + 1))
    assert response.status_code == 413
    assert ops_a.get(f"/api/cases/{case['id']}/evidence").json() == []


def test_pdf_pages_are_authorized_rasters_and_legacy_url_does_not_serve_original(
    ops_a, ops_b, foreign_ops, client
):
    case = create(ops_a).json()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=120)
    writer.add_blank_page(width=60, height=40)
    raw = io.BytesIO()
    writer.write(raw)
    response = upload(
        ops_a, case, raw.getvalue(), filename="pay record.pdf", media_type="application/pdf"
    )
    assert response.status_code == 201
    url = f"/api/cases/{case['id']}/evidence/{response.json()['id']}"
    for route, size in (("/content", (200, 240)), ("/preview?page=2", (120, 80))):
        page = ops_b.get(url + route)
        assert page.status_code == 200, page.text[:100] if not page.is_success else ""
        assert page.headers["content-type"] == "image/png"
        assert page.headers["x-preview-pages"] == "2"
        assert page.headers["content-disposition"] == "inline"
        assert "no-store" in page.headers["cache-control"]
        with Image.open(io.BytesIO(page.content)) as pixels:
            assert pixels.size == size
        assert client.get(url + route).status_code == 401
        assert foreign_ops.get(url + route).status_code == 404
    assert ops_a.get(url + "/preview?page=3").status_code == 404


def test_jpeg_has_one_preview_page(ops_a):
    case = create(ops_a).json()
    response = upload(
        ops_a, case, image_bytes("JPEG"), filename="photo.jpg", media_type="image/jpeg"
    )
    assert response.status_code == 201 and response.json()["media_type"] == "image/jpeg"
    assert (
        ops_a.get(
            f"/api/cases/{case['id']}/evidence/{response.json()['id']}/preview?page=2"
        ).status_code
        == 404
    )


def test_evidence_cannot_be_changed_or_deleted_even_directly(ops_a, runtime):
    case = create(ops_a).json()
    metadata = upload(ops_a, case).json()
    url = f"/api/cases/{case['id']}/evidence/{metadata['id']}/content"
    assert ops_a.delete(url).status_code == 405
    for operation in (
        "UPDATE case_evidence SET filename = 'forged.png'",
        "DELETE FROM case_evidence",
    ):
        with pytest.raises(DBAPIError), runtime["factory"]() as db:
            db.execute(text(operation))
    assert ops_a.get(url).status_code == 200
