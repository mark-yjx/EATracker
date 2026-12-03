"""Page-at-a-time PDF previews. Only raster pixels leave the renderer."""

import io
import math
import subprocess
import sys
from threading import BoundedSemaphore

from app.core.errors import ApiError

_RENDER_SLOTS = BoundedSemaphore(2)


def raster_page(content: bytes, number: int) -> tuple[bytes, int]:
    """Run PDFium without scripting, forms, or annotations in a short-lived worker."""
    if not _RENDER_SLOTS.acquire(blocking=False):
        raise ApiError(503, "PREVIEW_BUSY", "The preview is busy. Please try again.")
    try:
        result = subprocess.run(  # noqa: S603
            [sys.executable, "-m", __name__, str(number)],
            input=content,
            capture_output=True,
            timeout=12,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        raise ApiError(
            503, "PREVIEW_UNAVAILABLE", "The PDF preview could not be rendered."
        ) from None
    finally:
        _RENDER_SLOTS.release()
    if result.returncode == 2:
        raise ApiError(404, "PAGE_NOT_FOUND", "This page does not exist.")
    if result.returncode or not result.stdout[2:].startswith(b"\x89PNG\r\n\x1a\n"):
        raise ApiError(422, "PREVIEW_UNAVAILABLE", "This PDF page could not be rendered.")
    return result.stdout[2:], int.from_bytes(result.stdout[:2], "big")


def _render(content: bytes, number: int) -> bytes:
    import pypdfium2 as pdfium

    with pdfium.PdfDocument(content) as doc:
        count = len(doc)
        if not 1 <= number <= count <= 200:
            raise IndexError
        page = doc[number - 1]
        width, height = page.get_size()
        if not all(math.isfinite(v) and v > 0 for v in (width, height)):
            raise ValueError("Invalid page dimensions")
        scale = min(2.0, 2048 / max(width, height))
        # PDFium supports fractional scaling although its annotation infers int.
        bitmap = page.render(scale=scale, draw_annots=False, may_draw_forms=False)  # pyright: ignore[reportArgumentType]
        output = io.BytesIO()
        bitmap.to_pil().save(output, format="PNG")
        return count.to_bytes(2, "big") + output.getvalue()


def _worker() -> int:
    try:
        # The shipped container runs Linux. Restrict native allocations and CPU
        # before opening the document; the parent also times out hung workers.
        if sys.platform.startswith("linux"):
            import resource

            resource.setrlimit(resource.RLIMIT_CPU, (8, 8))
            resource.setrlimit(resource.RLIMIT_AS, (768 << 20, 768 << 20))
        content = sys.stdin.buffer.read((10 << 20) + 1)
        if len(content) > (10 << 20):
            return 1
        sys.stdout.buffer.write(_render(content, int(sys.argv[1])))
        return 0
    except IndexError:
        return 2
    except Exception:
        return 1


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(_worker())
