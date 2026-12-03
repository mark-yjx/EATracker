"""Phase 3 package 03, R05 / A03: external Payment References keep their letter case.

Imports trim the reference but no longer upper-case it. References that differ only
by letter case never become two obligations silently: earlier (legacy upper-cased)
imports, later imports and rows in the same file are all reported for review, and
a case-insensitive unique index protects concurrent confirmations.
"""

import pytest
from case_helpers import MINIMAL, create
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from test_case_import_canonical import _record_import
from test_case_import_confirm import confirm
from test_case_imports import csv_of, rows_by_number, upload
from test_cases_migration import NOW, _seed_existing_case, _sql, database_at

from alembic import command
from app.modules.imports import template
from app.modules.imports.models import CaseImportReference


def _payload(reference, subject="Marking", description="Term 3"):
    return template.canonical_payload(
        {"payment_reference": reference, "subject": subject, "description": description}
    )


def test_reference_is_trimmed_and_keeps_case_and_punctuation(ops_a):
    batch = upload(ops_a, csv_of("  Ref-007/a.B ,Marking,Term 3,,,")).json()
    [row] = batch["rows"]
    assert row["payment_reference"] == row["values"]["payment_reference"] == "Ref-007/a.B"
    assert row["normalizations"] == [
        {"field": "payment_reference", "reason": "Removed spaces at the start or end."}
    ]
    assert (row["status"], row["identity_note"]) == ("ready", None)
    saved = confirm(ops_a, batch).json()
    case_id = saved["result"]["cases"][0]["case_id"]
    assert ops_a.get(f"/api/cases/{case_id}").json()["import_reference"] == "Ref-007/a.B"


def test_legacy_upper_cased_import_is_a_reviewable_conflict_not_a_new_case(ops_a, runtime):
    legacy = _record_import(runtime, ops_a, _payload("PAY-7"), version=1)
    batch = upload(ops_a, csv_of("pay-7,Marking,Term 3,,,")).json()
    [row] = batch["rows"]
    assert (row["status"], row["selectable"]) == ("conflict", False)
    assert row["matches"]["case_id"] == legacy["id"]
    assert "only by letter case" in row["identity_note"]
    assert "earlier import that upper-cased" in row["identity_note"]
    assert confirm(ops_a, batch).json()["result"]["created"] == 0


def test_exact_repeat_of_a_legacy_import_is_still_a_duplicate(ops_a, runtime):
    legacy = _record_import(runtime, ops_a, _payload("PAY-8"), version=1)
    batch = upload(ops_a, csv_of("PAY-8,Marking,Term 3,,,", "PAY-8,Marking,Term 4,,,")).json()
    rows = rows_by_number(batch)
    assert [rows[n]["status"] for n in (2, 3)] == ["duplicate", "conflict"]
    assert rows[2]["matches"]["case_id"] == legacy["id"]
    assert rows[2]["identity_note"] is None


def test_case_variant_of_a_current_import_is_a_conflict(ops_a, runtime):
    existing = _record_import(runtime, ops_a, _payload("Pay-9"))
    [row] = upload(ops_a, csv_of("PAY-9,Marking,Term 3,,,")).json()["rows"]
    assert (row["status"], row["matches"]["case_id"]) == ("conflict", existing["id"])
    assert "only by letter case from 'Pay-9'" in row["identity_note"]
    assert "upper-cased" not in row["identity_note"]


def test_case_variants_in_one_file_need_a_choice(ops_a):
    batch = upload(ops_a, csv_of("PAY-10,Marking,Term 3,,,", "pay-10,Marking,Term 3,,,")).json()
    rows = rows_by_number(batch)
    assert [rows[n]["status"] for n in (2, 3)] == ["choice_required", "choice_required"]
    (group,) = batch["conflict_groups"]
    assert group["row_numbers"] == [2, 3]


def test_reference_equal_to_an_internal_payment_id_is_explained(ops_a):
    case = create(ops_a, MINIMAL).json()
    [row] = upload(ops_a, csv_of(f"{case['payment_id'].lower()},Marking,Term 3,,,")).json()["rows"]
    assert (row["status"], row["matches"]["case_id"]) == ("conflict", case["id"])
    assert f"internal Payment ID {case['payment_id']}" in row["identity_note"]


def test_database_refuses_case_only_reference_variants(ops_a, runtime):
    first = create(ops_a, MINIMAL).json()
    second = create(ops_a, MINIMAL).json()
    _record_import(runtime, ops_a, _payload("Race-1"))
    with runtime["factory"]() as db:
        team_id = db.query(CaseImportReference.operations_team_id).scalar()
        db.add(
            CaseImportReference(
                operations_team_id=team_id,
                payment_reference="RACE-1",
                canonical_version=template.CANONICAL_VERSION,
                content_sha256="0" * 64,
                snapshot=_payload("RACE-1"),
                case_id=second["id"],
                created_at=runtime["clock"](),
            )
        )
        with pytest.raises(IntegrityError):
            db.commit()
    assert first["id"] != second["id"]


INSERT_REFERENCE = (
    "INSERT INTO case_import_references (id, operations_team_id, payment_reference, "
    "canonical_version, content_sha256, snapshot, case_id, created_at) "
    "VALUES (:n, :team, :reference, :version, 'h', '{}', 1, :now)"
)


@pytest.mark.parametrize("reference, refused", [("PAY-LEGACY", False), ("Pay-Mixed", True)])
def test_migration_adds_the_index_and_guards_downgrade(tmp_path, reference, refused):
    before, after = "0026_allocation_foundations", "0027_payment_reference_identity"
    with database_at(tmp_path, before) as (engine, migrate):
        team, _user = _seed_existing_case(engine)
        migrate(command.upgrade, after)
        with engine.begin() as connection:
            connection.execute(
                _sql(INSERT_REFERENCE),
                {"n": 1, "team": team, "reference": reference, "version": 2, "now": NOW},
            )
        if refused:
            with pytest.raises(RuntimeError, match="lower-case"):
                migrate(command.downgrade, before)
        else:
            migrate(command.downgrade, before)
            migrate(command.upgrade, after)
        with engine.connect() as connection:
            assert connection.execute(
                text("SELECT payment_reference FROM case_import_references")
            ).scalars().all() == [reference]
