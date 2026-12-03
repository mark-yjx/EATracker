"""EA-57: the import core is reusable by the forwarded-email intake.

`preview_records` takes rows another channel has already read and gives them the
same validation, duplicate/conflict classification and confirmation as a file
upload. Nothing is created before an authorised confirmation.
"""

import hashlib

import pytest
from case_helpers import fetch, history
from test_case_import_confirm import confirm
from test_case_imports import csv_of, rows_by_number, upload
from test_cases_migration import _seed_existing_case, database_at

from alembic import command
from app.core.errors import ApiError
from app.modules.cases.models import Case
from app.modules.imports import csv_reader, service
from app.modules.imports.models import CaseImportBatch
from app.modules.imports.template import MAX_RECORDS
from app.security.principal import Principal

LINES = (
    "EMAIL-001,Leadership workshop,Facilitation,SOW-1,10,85",
    "EMAIL-002,Data workshop,Facilitation,SOW-2,abc,85",  # invalid hours
)


def _principal(runtime, username="ops-a"):
    return Principal(runtime["users"][username], runtime["team_id"], frozenset({"operations"}))


def _email_preview(runtime, *lines, name="Fwd: new Cases"):
    data = csv_of(*lines)
    records = csv_reader.read(data)  # stands in for the email adapter's parser
    with runtime["factory"]() as db:
        batch = service.preview_records(
            db,
            _principal(runtime),
            records,
            source_name=name,
            source_sha256=hashlib.sha256(data).hexdigest(),
            now=runtime["clock"](),
        )
    return batch.model_dump(mode="json")


def _shape(batch):
    return {
        number: (row["status"], row["values"], sorted(row["errors"]), row["selectable"])
        for number, row in rows_by_number(batch).items()
    }


def test_email_rows_get_the_same_validation_as_a_file(ops_a, runtime, count_rows):
    batch = _email_preview(runtime, *LINES)
    assert (batch["file_format"], batch["file_name"]) == ("email", "Fwd: new Cases")
    assert count_rows(Case) == 0  # a preview creates nothing
    uploaded = upload(ops_a, csv_of(*LINES)).json()
    assert _shape(batch) == _shape(uploaded)


def test_confirming_an_email_batch_marks_the_case_source(ops_a, runtime):
    batch = _email_preview(runtime, LINES[0])
    response = confirm(ops_a, batch)
    assert response.status_code == 200, response.text
    case_id = response.json()["rows"][0]["case_id"]
    assert fetch(ops_a, case_id)["source"] == "email_import"
    created = history(ops_a, case_id)[-1]
    assert created["details"]["source"] == "email_import"


def test_a_redelivered_email_is_flagged_as_already_imported(ops_a, runtime):
    first = _email_preview(runtime, LINES[0])
    assert confirm(ops_a, first).status_code == 200
    again = _email_preview(runtime, LINES[0])
    [row] = again["rows"]
    # A duplicate delivery is shown as already imported and cannot be ticked.
    assert (row["status"], row["selectable"]) == ("duplicate", False)


def test_empty_or_oversized_input_is_refused(runtime):
    lines = [f"EMAIL-{n:03d},Workshop {n},Facilitation,SOW-1,1,85" for n in range(MAX_RECORDS)]
    records = csv_reader.read(csv_of(*lines))

    def attempt(rows):
        with runtime["factory"]() as db:
            return service.preview_records(
                db,
                _principal(runtime),
                rows,
                source_name="Fwd: Cases",
                source_sha256="0" * 64,
                now=runtime["clock"](),
            )

    with pytest.raises(ApiError) as empty:
        attempt([])
    assert (empty.value.status, empty.value.code) == (422, "IMPORT_FILE_INVALID")
    with pytest.raises(ApiError) as large:
        attempt(records + records[:1])
    assert large.value.status == 413
    assert attempt(records).row_count == MAX_RECORDS  # exactly at the limit is fine


def test_migration_allows_email_batches_and_downgrades_cleanly(tmp_path):
    before, after = "0022_case_deprecation", "0023_import_email_format"
    with database_at(tmp_path, before) as (engine, migrate):
        _seed_existing_case(engine)
        migrate(command.upgrade, after)
        migrate(command.downgrade, before)
        migrate(command.upgrade, after)


def test_parsed_preview_can_rollback_with_its_source_link(runtime, count_rows):
    data = csv_of(LINES[0])
    with runtime["factory"]() as db:
        batch = service.preview_records_in_transaction(
            db,
            _principal(runtime),
            csv_reader.read(data),
            source_name="Synthetic forwarded rows",
            source_sha256=hashlib.sha256(data).hexdigest(),
            now=runtime["clock"](),
        )
        assert batch.row_count == 1
        db.rollback()  # source/provenance attachment failed in the outer transaction
    assert count_rows(CaseImportBatch) == 0
    assert count_rows(Case) == 0
