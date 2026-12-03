"""Receipt → retained review → existing preview/confirmation, through real HTTP auth."""

import hashlib
import io
import sys
from concurrent.futures import ThreadPoolExecutor
from email.message import EmailMessage
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from test_case_imports import csv_of
from test_runtime_permissions import runtime_login  # noqa: F401

from app.core.config import Settings
from app.core.errors import ApiError
from app.main import create_app
from app.modules.accounts.models import User, UserCapability
from app.modules.audit.models import AuditEvent
from app.modules.audit.service import append_event
from app.modules.cases.models import Case
from app.modules.email_intake import service
from app.modules.email_intake.models import (
    EmailIntakeDelivery,
    EmailIntakeMessage,
    EmailIntakePart,
    EmailIntakePreview,
)
from app.modules.email_intake.parsing import MAX_MESSAGE_BYTES, parse
from app.modules.imports.models import CaseImportBatch
from app.security.policies import require_deprecated_case_view
from app.security.principal import Principal

TOKEN = "synthetic-email-receiver-token-32-characters"
RECIPIENT = "intake@synthetic.example"
URL = "/api/email-intake"
CSV = csv_of("MAIL-001,Marking,Reviewed forwarded payment,SOW-001,20,300")


def email_bytes(attachments=None, *, body="Please review the attached payment."):
    message = EmailMessage()
    message["From"] = "untrusted-sender@synthetic.example"
    message["To"] = "spoofed-team@synthetic.example"
    message["Date"] = "Tue, 27 Oct 2026 10:00:00 +1100"
    message["Message-ID"] = "<same-untrusted-id@synthetic.example>"
    message["Subject"] = "Forwarded payment"
    message.set_content(body)
    for name, content, mime in attachments or []:
        main, sub = mime.split("/", 1)
        message.add_attachment(content, maintype=main, subtype=sub, filename=name)
    return message.as_bytes()


def enable(settings, runtime):
    settings.email_intake_enabled = True
    settings.email_intake_token = SecretStr(TOKEN)
    settings.email_intake_user_id = runtime["users"]["ops-a"]
    settings.email_intake_team_id = runtime["team_id"]
    settings.email_intake_recipient = RECIPIENT


@pytest.fixture
def receiver(runtime, client):
    enable(runtime["app"].state.settings, runtime)
    return client


def receive(client, raw=None, key="delivery-1", headers=None):
    return client.post(
        URL + "/receive",
        content=raw if raw is not None else email_bytes([("cases.csv", CSV, "text/csv")]),
        headers={
            "Authorization": "Bearer " + TOKEN,
            "Content-Type": "message/rfc822",
            "X-Envelope-To": RECIPIENT,
            "X-Delivery-ID": key,
            **(headers or {}),
        },
    )


def test_mail_to_review_to_explicit_confirmation_and_immutable_case_provenance(
    receiver, ops_b, count_rows, runtime
):
    raw = email_bytes([("cases.csv", CSV, "text/csv")])
    response = receive(receiver, raw)
    assert response.status_code == 202, response.text
    message_id = response.json()["message_id"]
    detail = ops_b.get(f"{URL}/{message_id}").json()
    assert detail["status"] == "review_required"
    assert detail["received_by_user_id"] == str(runtime["users"]["ops-a"])
    assert detail["recipient"] == RECIPIENT  # Never choose a team from the spoofed To header.
    assert detail["sha256"] == hashlib.sha256(raw).hexdigest()
    assert count_rows(Case) == 0 and count_rows(CaseImportBatch) == 0
    part = next(p for p in detail["parts"] if p["review_kind"] == "csv")
    original = ops_b.get(f"{URL}/{message_id}/original")
    assert original.content == raw and "attachment" in original.headers["content-disposition"]
    assert original.headers["content-type"] == "application/octet-stream"
    assert original.headers["x-content-type-options"] == "nosniff"
    attachment = ops_b.get(f"{URL}/{message_id}/parts/{part['id']}/content")
    assert attachment.content == CSV
    response = ops_b.post(f"{URL}/{message_id}/previews", json={"part_id": part["id"]})
    assert response.status_code == 201, response.text
    batch = response.json()
    assert batch["counts"]["ready"] == 1 and count_rows(Case) == 0
    confirmed = ops_b.post(
        f"/api/case-imports/{batch['id']}/confirm",
        json={"preview_version": 1, "excluded_row_ids": [], "group_choices": []},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert count_rows(Case) == 1
    assert (
        ops_b.post(
            f"/api/case-imports/{batch['id']}/confirm",
            json={"preview_version": 1, "excluded_row_ids": [], "group_choices": []},
        ).json()
        == confirmed.json()
    )
    detail = ops_b.get(f"{URL}/{message_id}").json()
    assert detail["status"] == "has_confirmed_imports"
    case_id = detail["previews"][0]["case_ids"][0]
    with runtime["factory"]() as db:
        event = db.scalar(select(AuditEvent).where(AuditEvent.entity_kind == "case"))
        assert event.actor_user_id == UUID(ops_b.user_id)
        assert event.after_values["email_intake_id"] == message_id
        assert event.after_values["email_sha256"] == detail["sha256"]
        assert event.after_values["email_part_id"] == part["id"]
        assert event.entity_id == str(case_id)
    history = ops_b.get(f"{URL}/{message_id}/history").json()
    assert sorted(event["event_type"] for event in history) == [
        "email_intake.previewed",
        "email_intake.received",
    ]
    # Reforwarding changed RFC822 bytes still hits canonical payment-reference deduplication.
    again = receive(receiver, email_bytes([("renamed.csv", CSV, "text/csv")]), "delivery-2").json()
    d2 = ops_b.get(f"{URL}/{again['message_id']}").json()
    p2 = next(p for p in d2["parts"] if p["review_kind"] == "csv")
    b2 = ops_b.post(f"{URL}/{again['message_id']}/previews", json={"part_id": p2["id"]}).json()
    assert b2["counts"]["duplicate"] == 1 and count_rows(Case) == 1


def test_retries_delivery_aliases_and_message_id_is_not_a_dedup_authority(receiver, count_rows):
    raw = email_bytes()
    first = receive(receiver, raw).json()
    assert not first["duplicate"]
    assert receive(receiver, raw).json() == {**first, "duplicate": True}
    assert receive(receiver, raw, "alias").json() == {**first, "duplicate": True}
    changed = email_bytes(body="Different content, same untrusted Message-ID")
    assert receive(receiver, changed, "alias").status_code == 409
    assert receive(receiver, changed, "different").json()["message_id"] != first["message_id"]
    assert count_rows(EmailIntakeMessage) == 2 and count_rows(EmailIntakeDelivery) == 3
    assert count_rows(Case) == 0


@pytest.mark.parametrize(
    "headers,status",
    [
        ({"Authorization": "Bearer wrong"}, 401),
        ({"Origin": "http://testserver"}, 401),
        ({"X-Envelope-To": "another@synthetic.example"}, 422),
        ({"X-Delivery-ID": ""}, 422),
        ({"Content-Type": "application/json"}, 415),
    ],
)
def test_receiver_boundary(receiver, count_rows, headers, status):
    assert receive(receiver, headers=headers).status_code == status
    assert count_rows(EmailIntakeMessage) == 0


def test_receiver_disabled_and_cookie_alone_does_not_authorize(runtime, client, ops_a):
    assert receive(client).status_code == 503
    enable(runtime["app"].state.settings, runtime)
    assert ops_a.post(URL + "/receive", content=email_bytes()).status_code == 401


@pytest.mark.parametrize("change", ["disabled", "team", "capability"])
def test_receiving_identity_is_rechecked(receiver, runtime, change):
    with runtime["factory"]() as db:
        user = db.get(User, runtime["users"]["ops-a"])
        if change == "disabled":
            user.active = False
        elif change == "team":
            user.operations_team_id = None
        else:
            db.delete(db.get(UserCapability, (user.id, "operations")))
        db.commit()
    assert receive(receiver).status_code == 503


def test_private_sources_and_csrf(receiver, ops_a, foreign_ops, admin, supervisor_api):
    message_id = receive(receiver).json()["message_id"]
    part_id = ops_a.get(f"{URL}/{message_id}").json()["parts"][0]["id"]
    for suffix in ("", "/original", "/history", f"/parts/{part_id}/content"):
        assert foreign_ops.get(f"{URL}/{message_id}{suffix}").status_code == 404
        assert admin.get(f"{URL}/{message_id}{suffix}").status_code == 403
        assert supervisor_api.get(f"{URL}/{message_id}{suffix}").status_code == 403
    assert foreign_ops.get(URL).json() == []
    assert len(ops_a.get(URL).json()) == 1
    assert (
        foreign_ops.post(f"{URL}/{message_id}/previews", json={"part_id": part_id}).status_code
        == 404
    )
    assert (
        ops_a.client.post(f"{URL}/{message_id}/previews", json={"part_id": part_id}).status_code
        == 403
    )


def test_unsupported_source_requires_reviewed_mapping_and_retains_correction(
    receiver, ops_b, runtime, count_rows
):
    raw = email_bytes([("unsafe.html", b"<script>alert(1)</script>", "text/html")])
    message_id = receive(receiver, raw).json()["message_id"]
    detail = ops_b.get(f"{URL}/{message_id}").json()
    part = next(p for p in detail["parts"] if p["filename"] == "unsafe.html")
    assert part["review_kind"] == "manual_review" and part["text"] == "" and part["issues"]
    endpoint = f"{URL}/{message_id}/previews"
    assert ops_b.post(endpoint, json={"part_id": part["id"]}).status_code == 422
    assert ops_b.post(endpoint, json={"reviewed_csv": CSV.decode()}).status_code == 422
    result = ops_b.post(
        endpoint,
        json={
            "part_id": part["id"],
            "reviewed_csv": CSV.decode(),
            "review_note": "Mapped against the source; values checked.",
        },
    )
    assert result.status_code == 201, result.text
    assert count_rows(Case) == 0
    with runtime["factory"]() as db:
        source = db.scalar(select(EmailIntakePreview))
        assert source.reviewed_content == CSV and source.source_kind == "reviewed_csv"
    assert ops_b.get(f"{URL}/{message_id}/original").content == raw


def test_source_link_and_import_preview_roll_back_together(
    receiver, ops_b, monkeypatch, count_rows
):
    message_id = receive(receiver).json()["message_id"]
    part = next(
        p for p in ops_b.get(f"{URL}/{message_id}").json()["parts"] if p["review_kind"] == "csv"
    )

    def unavailable(*args, **kwargs):
        raise ApiError(503, "UNAVAILABLE", "Retry later.")

    monkeypatch.setattr(service.audit, "append_event", unavailable)
    response = ops_b.post(f"{URL}/{message_id}/previews", json={"part_id": part["id"]})
    assert response.status_code == 503
    assert count_rows(CaseImportBatch) == 0 and count_rows(EmailIntakePreview) == 0


@pytest.mark.parametrize(
    "model,column,value",
    [
        (EmailIntakeMessage, "subject", "changed"),
        (EmailIntakePart, "text", "changed"),
        (EmailIntakeDelivery, "delivery_key", "changed"),
        (EmailIntakePreview, "review_note", "changed"),
    ],
)
def test_sources_are_append_only(receiver, ops_b, runtime, model, column, value):
    message_id = receive(receiver).json()["message_id"]
    assert (
        ops_b.post(
            f"{URL}/{message_id}/previews",
            json={"reviewed_csv": CSV.decode(), "review_note": "Human reviewed."},
        ).status_code
        == 201
    )
    for operation in ("update", "delete"):
        with pytest.raises(DBAPIError), runtime["engine"].begin() as connection:
            statement = (
                model.__table__.update().values({column: value})
                if operation == "update"
                else model.__table__.delete()
            )
            connection.execute(statement)
    if runtime["engine"].dialect.name == "postgresql":
        with pytest.raises(DBAPIError), runtime["engine"].begin() as connection:
            connection.execute(text(f"TRUNCATE {model.__tablename__} CASCADE"))


def test_limits_and_malformed_content_stay_reviewable(receiver, ops_a, count_rows):
    assert receive(receiver, b"").status_code == 422
    assert receive(receiver, b"x" * (MAX_MESSAGE_BYTES + 1)).status_code == 413
    raw = b"Content-Type: multipart/mixed; boundary=missing\n\nBroken MIME"
    response = receive(receiver, raw)
    assert response.status_code == 202
    detail = ops_a.get(f"{URL}/{response.json()['message_id']}").json()
    assert detail["issues"] and count_rows(Case) == 0
    many = email_bytes([(f"{n}.txt", b"x", "text/plain") for n in range(101)])
    parsed = parse(many)
    assert any("100 MIME" in issue for issue in parsed.issues)


def test_digital_pdf_text_and_scan_are_distinguished_without_inferred_cases():
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    page = writer.add_blank_page(width=300, height=300)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})}
    )
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 20 200 Td (Payment needs review) Tj ET")
    page[NameObject("/Contents")] = writer._add_object(stream)
    output = io.BytesIO()
    writer.write(output)
    parsed = parse(email_bytes([("digital.pdf", output.getvalue(), "application/pdf")]))
    pdf = next(p for p in parsed.parts if p.filename == "digital.pdf")
    if sys.platform != "linux":
        # Unsupported address-space limits fail closed to manual review. Linux CI
        # verifies the actual production extraction worker below.
        assert pdf.review_kind == "manual_review" and pdf.issues
        return
    assert pdf.review_kind == "pdf_text" and "Payment needs review" in pdf.text
    blank = PdfWriter()
    blank.add_blank_page(width=300, height=300)
    output = io.BytesIO()
    blank.write(output)
    scanned = parse(email_bytes([("scan.pdf", output.getvalue(), "application/pdf")])).parts[-1]
    assert scanned.review_kind == "manual_review" and "No embedded text" in scanned.issues[0]
    broken = parse(email_bytes([("bad.pdf", b"%PDF-invalid", "application/pdf")])).parts[-1]
    assert broken.review_kind == "manual_review" and broken.issues


def test_deprecated_contract_preserves_team_scope_and_requires_a_reason(runtime):
    team_id, user_id = runtime["team_id"], runtime["users"]["ops-a"]
    supervisor = Principal(user_id, team_id, frozenset({"operations", "case_supervisor"}))
    require_deprecated_case_view(supervisor, team_id)
    with pytest.raises(ApiError) as error:
        require_deprecated_case_view(supervisor, uuid4())
    assert error.value.status == 404
    with pytest.raises(ApiError):
        require_deprecated_case_view(
            Principal(user_id, team_id, frozenset({"operations"})), team_id
        )
    with runtime["factory"]() as db:
        with pytest.raises(ApiError):
            append_event(
                db,
                supervisor,
                runtime["clock"],
                entity_kind="case",
                entity_id="42",
                event_type="case.deprecated",
                operations_team_id=team_id,
                before_values={"is_deprecated": False},
                after_values={"is_deprecated": True},
            )
        event = append_event(
            db,
            supervisor,
            runtime["clock"],
            entity_kind="case",
            entity_id="42",
            event_type="case.deprecated",
            operations_team_id=team_id,
            before_values={"is_deprecated": False, "stage": "Approved"},
            after_values={
                "is_deprecated": True,
                "stage": "Approved",
                "deprecated_by_user_id": user_id,
                "deprecated_at": runtime["clock"](),
            },
            reason="Duplicate business request; retain for audit.",
        )
        assert event.after_values["stage"] == "Approved"


def test_enabled_receiver_requires_complete_configuration():
    with pytest.raises(ValueError):
        Settings(environment="test", email_intake_enabled=True)


def test_concurrent_delivery_produces_one_message_and_one_audit(runtime, count_rows):
    if runtime["engine"].dialect.name != "postgresql":
        pytest.skip("Concurrency contract requires PostgreSQL unique constraints and locks.")
    enable(runtime["app"].state.settings, runtime)
    raw = email_bytes()

    def deliver(_):
        with TestClient(runtime["app"]) as client:
            return receive(client, raw).json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        receipts = list(pool.map(deliver, range(2)))
    assert len({r["message_id"] for r in receipts}) == 1
    assert sorted(r["duplicate"] for r in receipts) == [False, True]
    assert count_rows(EmailIntakeMessage) == 1 and count_rows(AuditEvent) == 1


def test_real_restricted_runtime_can_receive_and_review(runtime, runtime_login):  # noqa: F811
    engine, _role = runtime_login
    settings = Settings(environment="test")
    enable(settings, runtime)
    app = create_app(settings, engine=engine, clock=runtime["clock"])
    with TestClient(app) as client:
        result = receive(client)
        assert result.status_code == 202, result.text
