"""S2-06 selection, canonical snapshot and CSV/XLSX recovery contract through the real API."""

from uuid import UUID, uuid4

import pytest
from case_helpers import error_of, fetch, history
from sqlalchemy import delete, select
from test_case_import_confirm import assert_no_creation, confirm, preview, read
from test_case_imports import csv_of, upload
from test_case_imports_xlsx import preview as xlsx_preview
from test_case_imports_xlsx import workbook

from app.modules.accounts.models import UserCapability
from app.modules.audit.models import AuditEvent
from app.modules.cases.models import Case
from app.modules.imports import template
from app.modules.imports.models import CaseImportReference, CaseImportRow


def decisions(batch, *row_numbers):
    """One explicit candidate (or None) for each group, in preview order."""
    assert len(row_numbers) == len(batch["conflict_groups"])
    rows = {row["row_number"]: row["row_id"] for row in batch["rows"]}
    return [
        {"group_id": group["group_id"], "row_id": rows[number] if number else None}
        for group, number in zip(batch["conflict_groups"], row_numbers, strict=True)
    ]


def test_every_record_gets_an_outcome_and_selection_is_replayed(ops_a, ops_b, count_rows):
    historical = preview(ops_a, "H,S,D,,,")
    assert confirm(ops_a, historical).status_code == 200
    batch = preview(
        ops_a,
        "A,S,D,,,",  # 2 ready, excluded
        "B,first,D,,,",  # 3 group candidate, not selected
        "B,second,D,,,",  # 4 chosen candidate
        "B,second,D,,,",  # 5 duplicate of chosen row
        "C,first,D,,,",  # 6 group excluded
        "C,second,D,,,",  # 7 group excluded
        "H,S,D,,,",  # 8 historical duplicate
        "H,changed,D,,,",  # 9 historical conflict
        "I,,D,,,",  # 10 invalid
        "Z,S,D,,,",  # 11 ready, created
    )
    excluded = [batch["rows"][0]["row_id"]]
    choices = decisions(batch, 4, None)
    response = confirm(ops_b, batch, excluded=excluded, choices=choices)
    assert response.status_code == 200, response.text
    saved = response.json()
    result = saved["result"]
    assert (result["created"], result["skipped"], result["rejected"], result["updated"]) == (
        2,
        6,
        2,
        0,
    )
    assert sum(result[k] for k in ("created", "skipped", "rejected")) == batch["row_count"]
    assert [row["reason"] for row in result["rows"]] == [
        "USER_EXCLUDED",
        "NOT_SELECTED",
        "CREATED",
        "DUPLICATE",
        "USER_EXCLUDED",
        "USER_EXCLUDED",
        "DUPLICATE",
        "CONFLICT",
        "INVALID",
        "CREATED",
    ]
    assert [row["row_id"] for row in result["rows"]] == [row["row_id"] for row in batch["rows"]]
    assert [row["location"] for row in result["rows"]] == [row["location"] for row in batch["rows"]]
    assert result["rows"][3]["case_id"] == result["rows"][2]["case_id"]
    assert result["rows"][3]["payment_id"] == result["rows"][2]["payment_id"]
    assert fetch(ops_a, result["cases"][0]["case_id"])["subject"] == "second"
    # Ordering of decisions is immaterial; the same choices still return the exact result.
    assert confirm(ops_a, batch, excluded=excluded, choices=list(reversed(choices))).json() == saved
    assert read(ops_a, batch).json() == saved
    changed = confirm(ops_a, batch, excluded=excluded, choices=decisions(batch, 3, None))
    assert (changed.status_code, error_of(changed)["code"]) == (409, "IMPORT_SELECTION_CHANGED")
    assert count_rows(Case) == count_rows(CaseImportReference) == count_rows(AuditEvent) == 3


@pytest.mark.parametrize("change", ["include_ready", "choose_group"])
def test_zero_create_completion_remembers_exclusions(ops_a, ops_b, count_rows, change):
    batch = preview(ops_a, "A,S,D,,,", "B,one,D,,,", "B,two,D,,,")
    excluded, choices = [batch["rows"][0]["row_id"]], decisions(batch, None)
    saved = confirm(ops_a, batch, excluded=excluded, choices=choices).json()
    assert saved["status"] == "confirmed"
    assert saved["result"]["created"] == 0
    assert saved["result"]["skipped"] == 3
    assert {row["reason"] for row in saved["result"]["rows"]} == {"USER_EXCLUDED"}
    assert confirm(ops_b, batch, excluded=excluded, choices=choices).json() == saved
    changed = confirm(
        ops_b,
        batch,
        excluded=[] if change == "include_ready" else excluded,
        choices=decisions(batch, 3) if change == "choose_group" else choices,
    )
    assert (changed.status_code, error_of(changed)["code"]) == (409, "IMPORT_SELECTION_CHANGED")
    assert read(ops_b, batch).json() == saved
    assert count_rows(Case) == count_rows(CaseImportReference) == count_rows(AuditEvent) == 0


def test_unresolved_groups_block_all_creation_and_name_only_missing_groups(ops_a, count_rows):
    batch = preview(ops_a, "A,one,D,,,", "A,two,D,,,", "B,one,D,,,", "B,two,D,,,", "Z,S,D,,,")
    response = confirm(ops_a, batch, choices=decisions(batch, None, 4)[:1])
    assert (response.status_code, error_of(response)["code"]) == (409, "IMPORT_CHOICE_REQUIRED")
    assert error_of(response)["group_ids"] == [batch["conflict_groups"][1]["group_id"]]
    assert count_rows(Case) == 0
    assert read(ops_a, batch).json() == batch


@pytest.mark.parametrize(
    "bad",
    [
        "unknown_row",
        "foreign_row",
        "invalid_row",
        "duplicate_row",
        "group_in_exclusions",
        "repeated_exclusion",
        "unknown_group",
        "foreign_group",
        "wrong_group_candidate",
        "ready_in_group",
        "duplicate_group",
        "missing_row_id",
        "extra_payload",
    ],
)
def test_invalid_selection_never_creates_or_discloses_foreign_data(
    ops_a,
    ops_b,
    count_rows,
    bad,
):
    batch = preview(ops_a, "A,S,D,,,", "B,one,D,,,", "B,two,D,,,", "B,one,D,,,", "I,,D,,,")
    other = preview(ops_b, "F,one,D,,,", "F,two,D,,,", "G,S,D,,,")
    ready, first, second, duplicate, invalid = [row["row_id"] for row in batch["rows"]]
    choices, excluded = decisions(batch, 3), []
    match bad:
        case "unknown_row":
            excluded = [str(uuid4())]
        case "foreign_row":
            excluded = [other["rows"][2]["row_id"]]
        case "invalid_row":
            excluded = [invalid]
        case "duplicate_row":
            excluded = [duplicate]
        case "group_in_exclusions":
            excluded = [first]
        case "repeated_exclusion":
            excluded = [ready, ready]
        case "unknown_group":
            choices[0]["group_id"] = str(uuid4())
        case "foreign_group":
            choices[0]["group_id"] = other["conflict_groups"][0]["group_id"]
        case "wrong_group_candidate":
            choices[0]["row_id"] = other["rows"][0]["row_id"]
        case "ready_in_group":
            choices[0]["row_id"] = ready
        case "duplicate_group":
            choices.append({**choices[0], "row_id": second})
        case "missing_row_id":
            del choices[0]["row_id"]
        case "extra_payload":
            choices[0]["case"] = {"subject": "forged"}
    response = confirm(ops_a, batch, excluded=excluded, choices=choices)
    assert (response.status_code, error_of(response)["code"]) == (422, "VALIDATION_ERROR"), (
        response.text
    )
    assert count_rows(Case) == 0
    assert read(ops_a, batch).json() == batch
    assert all(row["row_id"] not in response.text for row in other["rows"])


@pytest.mark.parametrize("old_version", ["batch_rules", "row_rules", "payload_hash", "case_rules"])
def test_stale_canonical_payload_rolls_back_entire_batch(
    ops_a,
    runtime,
    count_rows,
    monkeypatch,
    old_version,
):
    batch = preview(ops_a, "A,S,D,,,", "Z,S,D,,,")
    if old_version == "batch_rules":
        monkeypatch.setattr(template, "CANONICAL_VERSION", template.CANONICAL_VERSION + 1)
    else:
        with runtime["factory"]() as db:
            row = db.get(CaseImportRow, UUID(batch["rows"][1]["row_id"]))
            if old_version == "row_rules":
                row.canonical_version = template.CANONICAL_VERSION + 1
            else:
                row.canonical = {**row.canonical, "case": {**row.canonical["case"], "subject": ""}}
                if old_version == "case_rules":
                    row.content_sha256 = template.payload_hash(row.canonical)
            db.commit()
    response = confirm(ops_a, batch)
    assert (response.status_code, error_of(response)["code"]) == (409, "IMPORT_PREVIEW_STALE")
    assert_no_creation(count_rows, runtime, batch)


def test_confirmation_uses_canonical_payload_not_display_values(ops_a, runtime, monkeypatch):
    batch = preview(ops_a, "A,Canonical title,D,,,")
    with runtime["factory"]() as db:
        row = db.get(CaseImportRow, UUID(batch["rows"][0]["row_id"]))
        row.values = {**row.values, "subject": "Display diagnostics are not the snapshot"}
        db.commit()
    saved = confirm(ops_a, batch).json()
    assert fetch(ops_a, saved["result"]["cases"][0]["case_id"])["subject"] == "Canonical title"
    # A completed batch remains recoverable after a canonical-rule deployment.
    monkeypatch.setattr(template, "CANONICAL_VERSION", template.CANONICAL_VERSION + 1)
    assert confirm(ops_a, batch).json() == saved


@pytest.mark.parametrize("initial_format", ["csv", "xlsx"])
def test_cross_format_reuploads_use_immutable_original_hours(ops_a, ops_b, runtime, initial_format):
    def uploaded(api, file_format, hours):
        if file_format == "csv":
            return preview(api, f" PAY-001 ,S,D,SOW-1,{hours},")
        return xlsx_preview(api, workbook(["PAY-001", "S", "D", "SOW-1", hours]))

    initial = uploaded(ops_a, initial_format, 10)
    saved = confirm(ops_b, initial).json()
    case_id = saved["result"]["cases"][0]["case_id"]
    edited = ops_a.patch(
        f"/api/cases/{case_id}",
        json={"expected_version": 1, "approved_hours": "12", "reason": "Ops checked the hours"},
    )
    assert edited.status_code == 200
    before_history = history(ops_a, case_id)
    assert before_history[-1]["details"]["file_format"] == initial_format
    for value, reason in ((10, "DUPLICATE"), (11, "CONFLICT")):
        other_format = "xlsx" if initial_format == "csv" else "csv"
        batch = uploaded(ops_b, other_format, value)
        result = confirm(ops_a, batch).json()["result"]
        assert result["rows"][0]["reason"] == reason
        assert result["created"] == 0
        assert fetch(ops_b, case_id)["approved_hours"] == "12.00"
    with runtime["factory"]() as db:
        ref = db.scalar(select(CaseImportReference).where(CaseImportReference.case_id == case_id))
        assert ref.snapshot["case"]["approved_hours"] == "10.00"
    assert history(ops_a, case_id) == before_history
    assert read(ops_b, initial).json() == confirm(ops_b, initial).json() == saved


def test_revoked_ops_capability_blocks_existing_session_and_confirmed_result(ops_a, runtime):
    pending = preview(ops_a, "A,S,D,,,")
    complete = preview(ops_a, "B,S,D,,,")
    assert confirm(ops_a, complete).status_code == 200
    with runtime["factory"]() as db:
        db.execute(
            delete(UserCapability).where(
                UserCapability.user_id == runtime["users"]["ops-a"],
                UserCapability.capability == "operations",
            )
        )
        db.commit()
    for batch in (pending, complete):
        assert confirm(ops_a, batch).status_code == 403
        assert read(ops_a, batch).status_code == 403


def test_full_100_row_batch_preserves_source_order_and_distinct_ids(ops_a, count_rows):
    response = upload(ops_a, csv_of(*(f"PAY-{i:03},S,D,,," for i in reversed(range(100)))))
    assert response.status_code == 201
    saved = confirm(ops_a, response.json()).json()
    assert saved["result"]["created"] == count_rows(Case) == 100
    assert len({row["payment_id"] for row in saved["result"]["cases"]}) == 100
    assert [row["row_number"] for row in saved["result"]["rows"]] == list(range(2, 102))
