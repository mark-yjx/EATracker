"""Bounded MIME parsing. Header values, extracted text and sender identity stay unverified."""

import hashlib
import json
import subprocess
import sys
from dataclasses import dataclass, field
from email import policy
from email.parser import BytesParser
from pathlib import PurePosixPath

from app.modules.email_intake.models import EmailIntakePart
from app.modules.imports.template import MAX_FILE_BYTES

MAX_MESSAGE_BYTES = 15 * 1024 * 1024
MAX_PARTS = 100
MAX_TEXT_CHARS = 64_000


def display_text(value: str, limit: int) -> str:
    return "".join(c for c in value if c.isprintable() or c in "\n\t\f")[:limit]


@dataclass
class ParsedMessage:
    message_id: str = ""
    sender: str = ""
    subject: str = ""
    issues: list[str] = field(default_factory=list)
    parts: list[EmailIntakePart] = field(default_factory=list)


def _pdf_text(content: bytes) -> tuple[str, list[str]]:
    if len(content) > 10 * 1024 * 1024:
        return "", ["PDF exceeds 10 MiB. Review the original and prepare the import template."]
    try:
        # Parsing/extraction happens in a CPU/memory bounded child, never in the API worker.
        result = subprocess.run(  # noqa: S603
            [sys.executable, "-m", "app.modules.email_intake.pdf_text"],
            input=content,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=10,
            check=False,
        )
        if result.returncode == 0:
            extracted = json.loads(result.stdout)
            # A trailing separator also marks a one-page extraction. Older stored
            # text without separators must not be presented with invented pages.
            text = "\f".join(extracted["pages"]) + "\f"
            if text.strip():
                return display_text(text, MAX_TEXT_CHARS), [
                    "Embedded text is unverified. Check it against the PDF before mapping fields."
                ]
            return "", ["No embedded text found. Review the scan or OCR output manually."]
    except (OSError, subprocess.TimeoutExpired, ValueError, KeyError):
        pass
    return "", ["PDF could not be safely extracted. Review the source and prepare the template."]


def parse(raw: bytes) -> ParsedMessage:
    result = ParsedMessage()
    # Bound MIME construction before the stdlib creates a complete message tree.
    # A conservative false positive retains the original for manual review.
    if raw.lower().count(b"\ncontent-type:") > MAX_PARTS or raw.count(b"\n--") > 2 * MAX_PARTS:
        result.issues.append("Message exceeds 100 MIME parts. Review the original .eml.")
        return result
    try:
        message = BytesParser(policy=policy.default).parsebytes(raw)
        result.message_id = display_text(str(message.get("Message-ID", "")), 500)
        result.sender = display_text(str(message.get("From", "")), 500)
        result.subject = display_text(str(message.get("Subject", "")), 500)
        if not message.get("From") or not message.get("Date"):
            result.issues.append("Missing sender or date header; verify the original message.")
        pdf_count = 0
        for position, part in enumerate(message.walk(), start=1):
            if position > MAX_PARTS:
                result.issues.append("Message exceeds 100 MIME parts. Review the original .eml.")
                break
            if part.defects:
                result.issues.append("Malformed MIME content; verify the retained original .eml.")
            if part.is_multipart():
                continue
            content = part.get_payload(decode=True)
            if not isinstance(content, bytes):
                result.issues.append("A MIME part could not be decoded; review the original .eml.")
                continue
            # get_payload also records invalid base64 defects; do not offer it as importable.
            issues = (
                ["Invalid MIME encoding; review and re-export this part."] if part.defects else []
            )
            media_type = part.get_content_type()[:127]
            filename = PurePosixPath((part.get_filename() or "").replace("\\", "/")).name
            filename = display_text(filename, 200).replace("\n", "").replace("\t", "")
            filename = filename.strip() or f"part-{position}.txt"
            extension = PurePosixPath(filename).suffix.lower()
            review_kind, text = "manual_review", ""
            if not issues and extension in {".csv", ".xlsx"}:
                if len(content) <= MAX_FILE_BYTES:
                    review_kind = extension[1:]
                else:
                    issues.append("Import files must be at most 1 MiB. Split using the template.")
            elif not issues and (extension == ".pdf" or media_type == "application/pdf"):
                pdf_count += 1
                if pdf_count <= 3:
                    text, issues = _pdf_text(content)
                else:
                    issues = [
                        "Only three PDFs are extracted per message. Review this file manually."
                    ]
                review_kind = "pdf_text" if text else "manual_review"
            elif not issues and media_type == "text/plain":
                try:
                    text = content.decode(part.get_content_charset() or "utf-8")
                except (UnicodeError, LookupError):
                    text = content.decode("utf-8", errors="replace")
                    issues.append("Text encoding is unclear. Check against the original.")
                if len(text) > MAX_TEXT_CHARS:
                    issues.append("Text preview truncated; download the full source for review.")
                text = display_text(text, MAX_TEXT_CHARS)
                review_kind = "text"
            elif not issues:
                issues.append(
                    "Unsupported automatic extraction (including HTML/images). "
                    "Review the original and map fields into the CSV template."
                )
            result.parts.append(
                EmailIntakePart(
                    position=position,
                    filename=filename,
                    media_type=media_type,
                    sha256=hashlib.sha256(content).hexdigest(),
                    size_bytes=len(content),
                    content=content,
                    review_kind=review_kind,
                    text=text,
                    issues=issues,
                )
            )
    except (ValueError, TypeError, RecursionError, LookupError):
        result.issues.append(
            "Message could not be fully parsed. Review the retained original .eml."
        )
    if not result.parts:
        result.issues.append("No readable content found. Supply a reviewed import template.")
    result.issues = list(dict.fromkeys(result.issues))
    return result
