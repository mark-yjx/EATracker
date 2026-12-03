"""Preview rendering, resource exhaustion, and invalid-result handling."""

import io
import subprocess
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from pypdf import PdfWriter

from app.core.errors import ApiError
from app.modules.evidence import pdf_preview


def sample():
    w = PdfWriter()
    w.add_blank_page(1200, 1800)
    stream = io.BytesIO()
    w.write(stream)
    return stream.getvalue()


def test_raster_is_bounded_and_missing_page_is_rejected():
    from PIL import Image

    png = pdf_preview._render(sample(), 1)
    assert int.from_bytes(png[:2], "big") == 1
    with Image.open(io.BytesIO(png[2:])) as image:
        assert image.height == 2048
    with pytest.raises(IndexError):
        pdf_preview._render(sample(), 2)


def test_corrupt_page_dimensions_fail_closed(monkeypatch):
    import pypdfium2 as pdfium

    monkeypatch.setattr(pdfium.PdfPage, "get_size", lambda self: (float("inf"), 10))
    with pytest.raises(ValueError, match="Invalid page dimensions"):
        pdf_preview._render(sample(), 1)


@pytest.mark.parametrize(
    ("result", "status"),
    [
        (OSError(), 503),
        (subprocess.TimeoutExpired("renderer", 12), 503),
        (SimpleNamespace(returncode=1, stdout=b""), 422),
        (SimpleNamespace(returncode=0, stdout=b"not pixels"), 422),
    ],
)
def test_renderer_failures_do_not_disclose_original_bytes(monkeypatch, result, status):
    stub = Mock(side_effect=result) if isinstance(result, Exception) else Mock(return_value=result)
    monkeypatch.setattr(pdf_preview.subprocess, "run", stub)
    with pytest.raises(ApiError) as e:
        pdf_preview.raster_page(b"source", 1)
    assert e.value.status == status


def test_busy_renderer_refuses_another_job(monkeypatch):
    slots = Mock()
    slots.acquire.return_value = False
    monkeypatch.setattr(pdf_preview, "_RENDER_SLOTS", slots)
    with pytest.raises(ApiError) as e:
        pdf_preview.raster_page(b"source", 1)
    assert e.value.status == 503
    slots.release.assert_not_called()


@pytest.mark.parametrize(
    ("source", "page", "outcome"),
    [(None, "1", 0), (None, "2", 2), (b"broken", "1", 1), (b"x" * (10 * 1024 * 1024 + 1), "1", 1)],
)
def test_worker_bounds_and_response_protocol(monkeypatch, source, page, outcome):
    import resource

    # Never install the worker's permanent limits on the pytest interpreter.
    limits = Mock()
    monkeypatch.setattr(resource, "setrlimit", limits)
    output = io.BytesIO()
    monkeypatch.setattr(
        pdf_preview,
        "sys",
        SimpleNamespace(
            platform="linux",
            stdin=SimpleNamespace(buffer=io.BytesIO(source if source is not None else sample())),
            stdout=SimpleNamespace(buffer=output),
            argv=["worker", page],
        ),
    )
    assert pdf_preview._worker() == outcome
    assert limits.call_count == 2
    if outcome == 0:
        assert output.getvalue()[2:].startswith(b"\x89PNG")
