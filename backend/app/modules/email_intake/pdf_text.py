"""Isolated, resource-bounded digital PDF text extraction; no OCR or field inference."""

import io
import json
import resource
import sys


def main() -> int:
    resource.setrlimit(resource.RLIMIT_CPU, (5, 5))
    try:
        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
    except (ValueError, OSError):
        # Some developer platforms cannot enforce address-space limits.
        # Fail closed to manual review; the deployed Linux worker enforces both.
        return 1
    from pypdf import PdfReader

    from app.modules.evidence.service import MAX_FILE_BYTES, validate_file

    content = sys.stdin.buffer.read(MAX_FILE_BYTES + 1)
    try:
        validate_file("source.pdf", "application/pdf", content)
        reader = PdfReader(io.BytesIO(content), strict=True)
        if len(reader.pages) > 50:
            return 1
        pages = []
        length = 0
        for page in reader.pages:
            text = page.extract_text() or ""
            pages.append(text)
            length += len(text) + 1
            if length > 64_000:
                # Incomplete extraction is never represented as a complete source.
                return 1
        print(json.dumps({"pages": pages}))
        return 0
    except Exception:
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
