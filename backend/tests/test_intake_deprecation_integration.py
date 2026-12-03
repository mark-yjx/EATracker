"""Cross-MR guarantees: retain sources without bypassing Deprecated Case access."""

from case_helpers import fetch
from test_case_deprecation import deprecate
from test_case_deprecation import deprecator as deprecator
from test_case_deprecation import supervisor as supervisor
from test_case_import_confirm import confirm
from test_case_imports import csv_of
from test_email_intake import URL, email_bytes, receive
from test_email_intake import receiver as receiver

from app.modules.cases.models import Case
from app.modules.email_intake.models import EmailIntakeMessage, EmailIntakePart


def test_mixed_email_source_is_supervisor_only_after_one_case_is_deprecated(
    receiver, ops_b, deprecator, supervisor, foreign_ops, count_rows
):
    content = csv_of(
        "MIXED-1,Retained title,Retained description,SOW-1,1,85",
        "MIXED-2,Active title,Active description,SOW-2,2,85",
    )
    raw = email_bytes([("mixed.csv", content, "text/csv")])
    receipt = receive(receiver, raw).json()
    root = f"{URL}/{receipt['message_id']}"
    detail = ops_b.get(root).json()
    part = next(p for p in detail["parts"] if p["review_kind"] == "csv")
    batch = ops_b.post(root + "/previews", json={"part_id": part["id"]}).json()
    confirmed = confirm(ops_b, batch)
    assert confirmed.status_code == 200, confirmed.text
    cases = [fetch(ops_b, row["case_id"]) for row in confirmed.json()["rows"]]
    assert all(case["source"] == "email_import" for case in cases)
    event = ops_b.get(f"/api/cases/{cases[0]['id']}/history").json()[-1]
    assert event["details"]["email_intake_id"] == receipt["message_id"]
    assert event["details"]["file_format"] == "csv"
    assert deprecate(deprecator, cases[0]).status_code == 200

    for suffix in ("", "/original", "/history", f"/parts/{part['id']}/content"):
        assert ops_b.get(root + suffix).status_code == 404, suffix
        assert foreign_ops.get(root + suffix).status_code == 404, suffix
        assert supervisor.get(root + suffix).status_code == 200, suffix
    assert ops_b.get(URL).json() == []
    assert len(supervisor.get(URL).json()) == 1
    assert ops_b.post(root + "/previews", json={"part_id": part["id"]}).status_code == 404
    assert ops_b.get(f"/api/case-imports/{batch['id']}").status_code == 404
    assert confirm(ops_b, batch).status_code == 404
    assert supervisor.get(root + "/original").content == raw
    assert ops_b.get(f"/api/cases/{cases[1]['id']}").status_code == 200
    assert count_rows(Case) == 2 and count_rows(EmailIntakeMessage) == 1
    assert count_rows(EmailIntakePart) == 2  # body and attachment remain intact
    # The private delivery receiver still acknowledges repeats without review data.
    assert receive(receiver, raw).json() == {**receipt, "duplicate": True}
    assert receive(receiver, raw, key="new-delivery-alias").json() == {
        **receipt,
        "duplicate": True,
    }
