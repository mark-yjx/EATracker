"""The published templates and examples work against the real preview API.

docs/case-import/ holds the templates users download and the synthetic
examples given to the frontend (!49) and acceptance tests (!50). These tests
upload them and compare the response with the recorded example responses, so
the documentation cannot drift from the API.

To re-record after an intended API change:
    UPDATE_IMPORT_EXAMPLES=1 uv run pytest tests/test_case_import_examples.py
"""

import json
import os
import re
from pathlib import Path

import pytest
from case_helpers import error_of
from openpyxl import load_workbook

from app.modules.imports import template

DOCS = Path(__file__).resolve().parents[2] / "docs" / "case-import"
TYPES = {
    "csv": "text/csv",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
}
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def upload(api, name: str):
    data = (DOCS / name).read_bytes()
    kind = name.rsplit(".", 1)[1]
    return api.post(
        "/api/case-imports/preview",
        content=data,
        headers={"Content-Type": TYPES[kind], "X-File-Name": name},
    )


def stable(body: dict, user_id: str) -> dict:
    """Replace generated IDs with readable placeholders, in order of appearance."""
    text = json.dumps(body, indent=2).replace(user_id, "00000000-0000-4000-8000-000000000001")
    names: dict[str, str] = {}

    def name(match: re.Match) -> str:
        value = match.group(0)
        if value.startswith("00000000-"):
            return value
        if value not in names:
            names[value] = f"{len(names) + 1:08d}-0000-4000-8000-{'0' * 12}"
        return names[value]

    return json.loads(UUID.sub(name, text))


def check(body: dict, user_id: str, recorded: str) -> None:
    path = DOCS / recorded
    body = stable(body, user_id)
    if os.environ.get("UPDATE_IMPORT_EXAMPLES"):
        path.write_text(json.dumps(body, indent=2) + "\n", encoding="utf-8")
    assert body == json.loads(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("kind", ["csv", "xlsx"])
def test_examples_give_the_recorded_preview(ops_a, kind):
    r = upload(ops_a, f"example-cases.{kind}")
    assert r.status_code == 201, r.text
    body = r.json()
    statuses = [row["status"] for row in body["rows"]]
    assert statuses == [
        "ready",
        "ready",
        "duplicate",
        "choice_required",
        "choice_required",
        "invalid",
    ]
    check(body, ops_a.user_id, f"example-preview-{kind}.json")


def test_csv_and_xlsx_examples_have_the_same_values(ops_a):
    csv_rows = upload(ops_a, "example-cases.csv").json()["rows"]
    xlsx_rows = upload(ops_a, "example-cases.xlsx").json()["rows"]
    valid = [n for n, row in enumerate(csv_rows) if row["status"] != "invalid"]
    assert [csv_rows[n]["values"] for n in valid] == [xlsx_rows[n]["values"] for n in valid]


@pytest.mark.parametrize("kind", ["csv", "xlsx"])
def test_empty_templates_are_recognised(ops_a, kind):
    r = upload(ops_a, f"case-import-template.{kind}")
    # Headers are accepted; the only problem is that there are no rows yet.
    assert (r.status_code, error_of(r)["code"]) == (422, "IMPORT_FILE_INVALID")
    assert set(error_of(r)["fields"]) == {"file"}
    assert "data row" in error_of(r)["fields"]["file"]


def test_example_file_error_response(ops_a):
    data = b"Payment Reference,Title,Owner\nPAY-1,Marking,someone\n"
    r = ops_a.post(
        "/api/case-imports/preview",
        content=data,
        headers={"Content-Type": "text/csv", "X-File-Name": "wrong-columns.csv"},
    )
    assert r.status_code == 422
    check(r.json(), ops_a.user_id, "example-file-error.json")


def test_templates_list_every_column(ops_a):
    header = (DOCS / "case-import-template.csv").read_text(encoding="utf-8").splitlines()[0]
    assert header.split(",") == list(template.HEADERS)


@pytest.mark.parametrize("name", ["case-import-template", "example-cases"])
def test_published_templates_use_australian_dates_and_match_downloads(name):
    public = DOCS.parents[1] / "frontend" / "public" / "import-templates"
    for extension in ("csv", "xlsx"):
        file_name = f"{name}.{extension}"
        assert (DOCS / file_name).read_bytes() == (public / file_name).read_bytes()
    workbook = load_workbook(DOCS / f"{name}.xlsx")
    try:
        sheet = workbook["Cases"]
        for column in ("G", "H"):
            assert sheet[f"{column}2"].number_format == "dd/mm/yyyy"
            assert sheet[f"{column}101"].number_format == "dd/mm/yyyy"
        instructions = " ".join(str(cell.value) for row in workbook["Instructions"] for cell in row)
        assert "DD/MM/YYYY" in instructions
        assert "YYYY-MM-DD" not in instructions
    finally:
        workbook.close()
