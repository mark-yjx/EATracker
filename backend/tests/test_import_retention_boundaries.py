"""Malformed imports and interrupted retention jobs fail without fabricated evidence."""

import asyncio
from datetime import UTC, datetime
from decimal import localcontext
from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import uuid4

import pytest
from sqlalchemy.exc import IntegrityError
from starlette.requests import Request

from app.core.errors import ApiError
from app.modules.imports import router, template
from app.modules.imports import service as imports
from app.modules.imports.template import DATE, NUMBER, RawCell
from app.modules.policy_evidence import service
from app.security.principal import Principal

NOW = datetime(2026, 11, 14, tzinfo=UTC)


@pytest.fixture
def principal():
    return Principal(uuid4(), uuid4(), frozenset({"operations", "account_admin"}))


def test_old_uppercase_snapshot_keeps_its_unrecoverable_spelling():
    original = {
        "canonical_version": template.LEGACY_UPPERCASE_VERSION,
        "payment_reference": "REF-ABC",
    }
    converted = template.upgrade_snapshot(original)
    assert converted == {**original, "canonical_version": template.CANONICAL_VERSION}
    assert original["canonical_version"] == template.LEGACY_UPPERCASE_VERSION


@pytest.mark.parametrize(
    "parser,cell,message",
    [
        ("text", RawCell(12, NUMBER), "Enter this value as text"),
        ("decimal", RawCell(True, NUMBER), "Enter a number"),
        ("decimal", RawCell(float("inf"), NUMBER), "Enter a number"),
        ("date", RawCell("not-a-date", DATE), "valid date"),
        ("date", RawCell("x", "unsupported"), "day/month/year"),
    ],
)
def test_invalid_cell_types_are_rejected_without_coercion(parser, cell, message):
    with pytest.raises(template._Reject, match=message):
        if parser == "text":
            template._text("description", cell, lambda _: None)
        elif parser == "decimal":
            template._decimal(cell, lambda _: None)
        else:
            template._date(cell, lambda _: None)


def test_decimal_context_failure_does_not_round_unrepresentable_import_value():
    with localcontext() as context:
        context.prec = 2
        with pytest.raises(template._Reject, match="at most 2 decimal places"):
            template._decimal(RawCell("12.34", NUMBER), lambda _: None)


def test_case_import_rejects_unsupported_media_type():
    with pytest.raises(ApiError) as error:
        router._file_format("source.csv", "image/png", b"not-csv")
    assert error.value.status == 415


def test_streamed_upload_enforces_limit_without_content_length(principal):
    chunks = iter(
        [
            {"type": "http.request", "body": b"x" * (1024 * 1024), "more_body": True},
            {"type": "http.request", "body": b"x", "more_body": False},
        ]
    )

    async def receive():
        return next(chunks)

    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/preview",
            "headers": [(b"content-type", b"text/csv"), (b"x-file-name", b"source.csv")],
        },
        receive,
    )
    with pytest.raises(ApiError) as error:
        asyncio.run(router.preview(request, principal, MagicMock(), NOW))
    assert error.value.status == 413


def test_reviewed_email_case_rows_require_a_valid_source_hash(principal):
    with pytest.raises(ValueError, match="SHA-256"):
        imports.preview_records_in_transaction(
            MagicMock(),
            principal,
            [None],
            source_name="Reviewed source",
            source_sha256="invalid",
            now=NOW,
        )


@pytest.mark.parametrize("limit", [0, 1001])
def test_retention_delivery_requires_bounded_batch_size(limit):
    with pytest.raises(ValueError, match="between 1 and 1000"):
        service.deliver_pending(MagicMock(), None, NOW, limit=limit)


@pytest.mark.parametrize("job", [None, NS(status="retained")])
def test_missing_or_already_retained_job_never_reuploads(job):
    db = MagicMock()
    db.get.return_value = job
    store = MagicMock()
    service.deliver_job(db, None, store, NOW, uuid4())
    store.retain.assert_not_called()
    db.commit.assert_not_called()


def test_disappearing_job_after_external_retention_never_invents_a_local_proof():
    db = MagicMock()
    db.get.side_effect = [
        NS(status="pending", object_key="proof", body="original bytes", attempts=0),
        None,
    ]
    with pytest.raises(RuntimeError, match="disappeared"):
        service.deliver_job(db, NS(evidence_retention_days=30), MagicMock(), NOW, uuid4())
    db.add.assert_not_called()


@pytest.mark.parametrize("fault", ["locked_race", "unique_race"])
def test_concurrent_bulletin_generation_retains_the_winning_original(monkeypatch, fault):
    db = MagicMock()
    db.scalar.side_effect = [None, uuid4() if fault == "locked_race" else None]
    monkeypatch.setattr(service, "due_periods", lambda *_: [("2026-11", NOW, NOW)])
    monkeypatch.setattr(service, "begin_write", MagicMock())
    monkeypatch.setattr(service, "lock_keys", MagicMock())
    insert = MagicMock(side_effect=IntegrityError("insert", {}, Exception("duplicate")))
    monkeypatch.setattr(service, "_insert_bulletin", insert)
    assert service.generate_due(db, None, NOW) == 0
    db.rollback.assert_called_once()
    db.commit.assert_not_called()
    assert insert.call_count == (fault == "unique_race")


@pytest.mark.parametrize("action", ["read", "correct"])
def test_missing_bulletin_is_not_found_and_cannot_be_corrected(principal, action):
    db = MagicMock()
    db.get.return_value = None
    with pytest.raises(ApiError) as error:
        if action == "read":
            service.read_bulletin(db, principal, uuid4())
        else:
            service.correct_bulletin(db, principal, uuid4(), "Correct retained evidence", NOW)
    assert error.value.code == "NOT_FOUND"
    db.add.assert_not_called()
