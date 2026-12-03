"""PDF layout extraction in a CPU/memory bounded child, following email intake."""

import io
import json
import resource
import sys


def main() -> int:
    try:
        resource.setrlimit(resource.RLIMIT_CPU, (5, 5))
        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
        from pypdf import PdfReader

        content = sys.stdin.buffer.read(1024 * 1024 + 1)
        if len(content) > 1024 * 1024 or not content.startswith(b"%PDF-"):
            return 1
        reader = PdfReader(io.BytesIO(content), strict=True)
        if reader.is_encrypted or not 1 <= len(reader.pages) <= 50:
            return 1
        pages: list[str] = []
        for page in reader.pages:
            pages.append(
                page.extract_text(extraction_mode="layout", layout_mode_space_vertically=False)
                or ""
            )
            if sum(map(len, pages)) > 250_000:
                return 1
        print(json.dumps(pages))
        return 0
    except Exception:
        # Platforms unable to enforce the memory bound fail closed, as email intake does.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
