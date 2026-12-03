"""Date preflight must agree with the workbook reader on the actual cell value.

The normal SpreadsheetML cell value is followed by a namespaced extension.
The real reader ignores that extension, so it must not change date validation.
No merged ranges or large allocations are used by these fixtures.
"""

import io
import zipfile

import pytest
from test_case_imports_xlsx import upload, workbook


def date_workbook(serial, extension_value=None):
    def date_format(_wb, sheet):
        sheet["D2"].number_format = "yyyy-mm-dd"

    data = workbook(
        ["P-1", "Title", "Description", serial],
        header=["Payment Reference", "Title", "Description", "Work Start Date"],
        setup=date_format,
    )
    if extension_value is None:
        return data
    output = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as source:
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as target:
            for entry in source.infolist():
                content = source.read(entry)
                if entry.filename == "xl/worksheets/sheet1.xml":
                    original = f"<v>{serial}</v>".encode()
                    extension = (
                        '<extLst><ext uri="urn:review:date-extension">'
                        f'<r:v xmlns:r="urn:review:date-extension">{extension_value}</r:v>'
                        "</ext></extLst>"
                    ).encode()
                    assert content.count(original) == 1
                    content = content.replace(original, original + extension)
                target.writestr(entry.filename, content)
    return output.getvalue()


@pytest.mark.parametrize("extension_value", [None, 59], ids=["control", "ignored-extension"])
def test_serial_60_is_rejected_even_with_a_namespaced_extension(ops_a, extension_value):
    response = upload(ops_a, date_workbook(60, extension_value))
    assert response.status_code == 201, response.text
    row = response.json()["rows"][0]
    assert row["status"] == "invalid", row
    assert "work_start_date" in row["errors"], row


@pytest.mark.parametrize("extension_value", [None, 60], ids=["control", "ignored-extension"])
def test_serial_59_stays_valid_with_a_namespaced_extension(ops_a, extension_value):
    response = upload(ops_a, date_workbook(59, extension_value))
    assert response.status_code == 201, response.text
    row = response.json()["rows"][0]
    assert row["status"] == "ready", row
    assert row["values"]["work_start_date"] == "1900-02-28", row
