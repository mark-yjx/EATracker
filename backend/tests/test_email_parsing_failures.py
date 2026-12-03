"""Untrusted MIME/PDF input degrades to retained manual review without hidden matching."""

import json
import subprocess
from datetime import date
from email.message import EmailMessage
from types import SimpleNamespace
from unittest.mock import MagicMock
from uuid import uuid4

import pytest

from app.modules.cases.models import Case
from app.modules.email_intake import matching, parsing, smtp_samples
from app.modules.email_intake.schemas import ExtractedField, ExtractionCandidate, SourceLocation
from app.security.principal import Principal


@pytest.mark.parametrize(
    "output,expected",
    [
        (b"{}", "safely"),
        (b"invalid", "safely"),
        (json.dumps({"pages": [" ", ""]}).encode(), "No embedded"),
    ],
)
def test_pdf_worker_unreadable_or_empty_output_requires_manual_review(
    monkeypatch, output, expected
):
    run = MagicMock(return_value=SimpleNamespace(returncode=0, stdout=output))
    monkeypatch.setattr(parsing.subprocess, "run", run)
    text, issues = parsing._pdf_text(b"%PDF-synthetic")
    assert text == "" and expected in issues[0]
    assert run.call_args.kwargs["timeout"] == 10


@pytest.mark.parametrize("error", [OSError("missing worker"), subprocess.TimeoutExpired("pdf", 10)])
def test_pdf_worker_failure_is_a_manual_review_issue(monkeypatch, error):
    monkeypatch.setattr(parsing.subprocess, "run", MagicMock(side_effect=error))
    assert "safely extracted" in parsing._pdf_text(b"pdf")[1][0]


def test_oversize_pdf_never_starts_a_child(monkeypatch):
    run = MagicMock()
    monkeypatch.setattr(parsing.subprocess, "run", run)
    assert "10 MiB" in parsing._pdf_text(b"x" * (10 * 1024 * 1024 + 1))[1][0]
    run.assert_not_called()


def message_with(content, *, charset=None):
    message = EmailMessage()
    message["From"] = "synthetic@example.test"
    message["Date"] = "Sat, 14 Nov 2026 12:00:00 +1100"
    message.set_content(content)
    if charset:
        message.set_param("charset", charset)
    return message


def test_unknown_charset_and_truncated_text_keep_raw_attachment_bytes():
    message = message_with("x" * (parsing.MAX_TEXT_CHARS + 10), charset="unknown-synthetic-codec")
    part = parsing.parse(message.as_bytes()).parts[0]
    assert len(part.text) == parsing.MAX_TEXT_CHARS
    assert any("encoding is unclear" in issue for issue in part.issues)
    assert any("preview truncated" in issue for issue in part.issues)
    assert len(part.content) > len(part.text)


def test_pdf_extraction_budget_and_oversize_imports_are_per_message(monkeypatch):
    message = message_with("Review source")
    for index in range(4):
        message.add_attachment(
            b"pdf", maintype="application", subtype="pdf", filename=f"{index}.pdf"
        )
    message.add_attachment(
        b"x" * (parsing.MAX_FILE_BYTES + 1), maintype="text", subtype="csv", filename="large.csv"
    )
    extract = MagicMock(return_value=("retained text\f", []))
    monkeypatch.setattr(parsing, "_pdf_text", extract)
    result = parsing.parse(message.as_bytes())
    assert extract.call_count == 3
    assert "Only three PDFs" in result.parts[4].issues[0]
    assert result.parts[4].review_kind == "manual_review"
    assert "at most 1 MiB" in result.parts[5].issues[0]


def test_mime_walk_budget_handles_nested_parser_output(monkeypatch):
    root = MagicMock()
    root.get.return_value = "present"
    part = MagicMock()
    part.defects = []
    part.is_multipart.return_value = True
    root.walk.return_value = iter([part] * (parsing.MAX_PARTS + 1))
    monkeypatch.setattr(
        parsing, "BytesParser", MagicMock(return_value=SimpleNamespace(parsebytes=lambda _: root))
    )
    result = parsing.parse(b"bounded input")
    assert any("100 MIME parts" in item for item in result.issues)
    assert any("No readable content" in item for item in result.issues)


def test_malformed_and_undecodable_parts_are_retained_as_manual_issues(monkeypatch):
    root = MagicMock()
    root.get.return_value = "present"
    part = MagicMock()
    part.defects = ["synthetic malformed boundary"]
    part.is_multipart.return_value = False
    part.get_payload.return_value = None
    root.walk.return_value = [part]
    monkeypatch.setattr(
        parsing, "BytesParser", MagicMock(return_value=SimpleNamespace(parsebytes=lambda _: root))
    )
    issues = parsing.parse(b"bounded input").issues
    assert any("Malformed MIME" in item for item in issues)
    assert any("could not be decoded" in item for item in issues)


@pytest.mark.parametrize("error", [ValueError(), TypeError(), RecursionError(), LookupError()])
def test_parser_failure_returns_manual_review_instead_of_losing_the_message(monkeypatch, error):
    monkeypatch.setattr(parsing, "BytesParser", MagicMock(side_effect=error))
    result = parsing.parse(b"bad MIME")
    assert any("could not be fully parsed" in item for item in result.issues)
    assert not result.parts


@pytest.mark.parametrize("kind,count", [("csv", 1), ("duplicate", 2), ("xlsx", 1), ("text", 1)])
def test_synthetic_smtp_sender_uses_only_isolated_mailbox_and_repeats_identical_delivery(
    monkeypatch, kind, count
):
    smtp = MagicMock()
    monkeypatch.setattr(smtp_samples.smtplib, "SMTP", smtp)
    assert smtp_samples.send_sample(kind, "intake@synthetic.test") == count
    smtp.assert_called_once_with("mailpit", 1025, timeout=10)
    deliveries = smtp.return_value.__enter__.return_value.sendmail.call_args_list
    assert len(deliveries) == count
    assert all(
        call.args[:2] == ("coordinator@donut.test", ["intake@synthetic.test"])
        for call in deliveries
    )
    assert len({call.args[2] for call in deliveries}) == 1


def test_missing_workbook_sheet_fails_before_sending_synthetic_email(monkeypatch):
    monkeypatch.setattr(smtp_samples, "Workbook", lambda: SimpleNamespace(active=None))
    with pytest.raises(RuntimeError, match="no worksheet"):
        smtp_samples.sample_bytes("xlsx", "intake@synthetic.test")


def candidate(**fields):
    part_id = uuid4()
    return ExtractionCandidate(
        id="candidate",
        part_id=part_id,
        classification="unknown",
        classification_reason="Synthetic source",
        fields={
            name: [
                ExtractedField(
                    raw=value,
                    suggested=value,
                    source=SourceLocation(part_id=part_id, filename="source.csv", snippet=value),
                )
                for value in values
            ]
            for name, values in fields.items()
        },
    )


def test_matching_reports_all_conflicting_identifiers_and_uncorroborated_fields():
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations"}))
    item = candidate(
        payment_reference=["REF-A", "REF-B"],
        internal_payment_id=["OTHER"],
        business_reference=["SOW-1", "SOW-2"],
        chartfield=["CF-A"],
        recipient_zid=["z1234567"],
    )
    record = Case(
        id=1,
        payment_id="INTERNAL-A",
        subject="Synthetic case",
        business_reference="SOW-1",
        chartfield=None,
    )
    db.execute.return_value = [(record, "ref-a")]
    matching.add_matches(db, principal, item)
    assert item.match_status == "identity_conflict"
    conflicts = item.matches[0].conflicts
    assert any("Several External" in text for text in conflicts)
    assert any("letter case" in text for text in conflicts)
    assert any("does not identify" in text for text in conflicts)
    assert any("Conflicting source business_reference" in text for text in conflicts)
    assert any("no chartfield" in text for text in item.issues)
    assert any("cannot corroborate recipient_zid" in text for text in item.issues)
    db.add.assert_not_called()
    db.commit.assert_not_called()


def test_candidate_limit_exposes_ambiguity_and_compound_attributes_never_auto_identify():
    db = MagicMock()
    principal = Principal(uuid4(), uuid4(), frozenset({"operations", "case_supervisor"}))
    item = candidate(business_reference=["SOW-A"], work_start_date=["2026-11-01"])
    db.execute.return_value = [
        (
            Case(
                id=n + 1,
                payment_id=f"P-{n}",
                subject="Synthetic",
                business_reference="SOW-A",
                work_start_date=date(2026, 11, 1),
            ),
            None,
        )
        for n in range(21)
    ]
    matching.add_matches(db, principal, item)
    assert len(item.matches) == 20 and item.match_status == "candidates"
    assert any("More than 20" in text for text in item.issues)
    assert all(
        match.evidence == ["business_reference: SOW-A", "work_start_date: 2026-11-01"]
        for match in item.matches
    )
