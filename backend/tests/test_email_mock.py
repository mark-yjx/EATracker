"""Opt-in mock mailbox uses the real authenticated intake and confirmation path."""

from uuid import uuid4

from app.modules.cases.models import Case
from app.modules.email_intake.models import EmailIntakeMessage

URL = "/api/email-intake"


def test_mock_requires_opt_in_operations_and_csrf(runtime, ops_a, admin, count_rows):
    payload = {"delivery_id": str(uuid4())}
    assert ops_a.get(URL + "/configuration").json()["mock_enabled"] is False
    assert ops_a.post(URL + "/mock-deliveries", json=payload).status_code == 404
    runtime["settings"].email_intake_mock_enabled = True
    assert admin.post(URL + "/mock-deliveries", json=payload).status_code == 403
    assert ops_a.client.post(URL + "/mock-deliveries", json=payload).status_code == 403
    assert count_rows(EmailIntakeMessage) == 0


def test_mock_retry_is_one_retained_message_and_confirmation_is_explicit(
    runtime, ops_a, ops_b, foreign_ops, count_rows
):
    runtime["settings"].email_intake_mock_enabled = True
    payload = {"delivery_id": str(uuid4())}
    first = ops_a.post(URL + "/mock-deliveries", json=payload)
    assert first.status_code == 202, first.text
    message_id = first.json()["message_id"]
    retry = ops_a.post(URL + "/mock-deliveries", json=payload)
    assert retry.status_code == 202
    assert retry.json()["message_id"] == message_id and retry.json()["duplicate"]
    assert count_rows(EmailIntakeMessage) == 1 and count_rows(Case) == 0
    assert foreign_ops.get(f"{URL}/{message_id}").status_code == 404
    assert foreign_ops.get(URL).json() == []
    detail = ops_b.get(f"{URL}/{message_id}").json()
    assert detail["recipient"] == "mock-intake@donut.invalid"
    raw = ops_b.get(f"{URL}/{message_id}/original").content
    assert b"X-DONUT-Source: synthetic-mock-mailbox" in raw
    part = next(item for item in detail["parts"] if item["review_kind"] == "csv")
    response = ops_b.post(f"{URL}/{message_id}/previews", json={"part_id": part["id"]})
    assert response.status_code == 201, response.text
    batch = response.json()
    assert batch["counts"]["ready"] == 1 and count_rows(Case) == 0
    response = ops_b.post(
        f"/api/case-imports/{batch['id']}/confirm",
        json={
            "preview_version": batch["preview_version"],
            "excluded_row_ids": [],
            "group_choices": [],
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["result"]["created"] == 1 and count_rows(Case) == 1
    source = ops_b.get(f"{URL}/{message_id}").json()
    assert source["status"] == "has_confirmed_imports" and source["previews"][0]["case_ids"]
    again = ops_b.post(f"{URL}/{message_id}/previews", json={"part_id": part["id"]}).json()
    assert again["counts"]["duplicate"] == 1
    assert count_rows(Case) == 1
