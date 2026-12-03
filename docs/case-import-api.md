# Case import API (CSV and XLSX, create-only)

**Owner: the case maintainer · Tasks: EA-40 (preview, S2-05, !47), EA-41 (confirmation, S2-06, !48, the access maintainer) · Story: EA-8**

> **Status:** preview and batch read (S2-05) are implemented in !47; confirmation and recoverable results (S2-06) are implemented in !48 as described in section 9. !49 integrates both backends, the parser review fixes and the shared migration head. Local real-backend browser checks cover CSV/XLSX, conflict selection, 1/100/101 boundaries, teammate takeover, lost replies, repeat confirmation and team/capability isolation; the complete browser suite passes 44 tests with no skips. Sprint 2 QA/manual work in !50 and customer acceptance remain separate. The template and rules are the team's v1 design (19 Oct 2026, recorded on !47), based on the project coordinator and the client representative's feedback: we define the template, duplicates are skipped with a reason, and a file has at most 100 rows.

This is the first import slice: CSV and XLSX, create new Cases only. It builds on [cases-api.md](cases-api.md) (Case fields, validation and errors) and [auth-api.md](auth-api.md) (sessions, CSRF and capabilities). All sample data is synthetic.

Files in [`docs/case-import/`](case-import/):

| File | Use |
| --- | --- |
| `case-import-template.csv`, `case-import-template.xlsx` | Empty templates for users. The XLSX has a Cases sheet (text and date formats preset) and an Instructions sheet |
| `example-cases.csv`, `example-cases.xlsx` | The same six synthetic rows in both formats: ready, normalised, duplicate, a conflict group and an invalid row |
| `example-preview-csv.json`, `example-preview-xlsx.json` | The real preview responses for the examples (IDs replaced by placeholders) |
| `example-file-error.json` | A whole-file error (wrong columns) |
| `confirmation-examples.json` | Authenticated confirmation request/result excerpts and recovery errors for !49/!50 |

`backend/scripts/build_case_import_files.py` builds the templates and examples. `backend/tests/test_case_import_examples.py` uploads them and checks the recorded responses, so these files cannot drift from the API.

## 1. Scope

| In this slice | Not in this slice |
| --- | --- |
| Upload one CSV or XLSX file; preview every row with its outcome | Updating or overwriting existing Cases (remains in EA-8) |
| Choose rows and resolve conflicts, then create the chosen rows as new Cases (S2-06) | Legacy .xls, macro workbooks, PDF or email ingestion |
| Skip exact duplicates, reject conflicts with earlier imports | Field mapping chosen by the user (one fixed template) |
| Read a batch and its results again after a refresh or lost response | Editing values inside the preview |

Completing S2-05 and S2-06 does not complete EA-8.

## 2. Endpoints

| Method | Path | Purpose | Task |
| --- | --- | --- | --- |
| POST | `/api/case-imports/preview` | Upload a file and create a previewed batch. Creates no Case | S2-05 |
| GET | `/api/case-imports/{import_id}` | Read a batch: rows, conflict groups, status and, once confirmed, results | S2-05 (results by S2-06) |
| POST | `/api/case-imports/{import_id}/confirm` | Create the selected rows as Cases, atomically | S2-06 (section 9) |

The forwarded-email intake does not upload a file: it calls `imports.service.preview_records`, which stores a batch with `file_format: "email"` through the same validation and is confirmed with the same endpoint. See [case-deprecation-api.md](case-deprecation-api.md), section 7 (EA-57).

## 3. Access

- All endpoints need a valid session, the `operations` capability and an Operations team, checked on the backend for every request. An account with only `account_admin` gets 403; a combined account is limited to its own team.
- Writes need the allowed `Origin` and `X-CSRF-Token`, as for Cases.
- A batch belongs to the uploader's team. Any Operations colleague in that team can read and confirm it (same-team takeover); the actual confirmer is recorded. A batch of another team returns 404.

## 4. Template

### Columns

Headers are matched after trimming spaces, ignoring case, in any order. Optional columns may be left out.

| Header | Case field | Required | Rules |
| --- | --- | --- | --- |
| Payment Reference | (import key) | Yes | The user's stable reference for one payment obligation, up to 100 characters. See below |
| Title | `subject` | Yes | 1 to 200 characters |
| Description | `description` | Yes | 1 to 2000 characters |
| SOW Reference | `business_reference` | No | Engagement or SOW, up to 100 characters. Shared by several payments |
| Approved Hours | `approved_hours` | No | 0 or more, at most 2 decimal places |
| Agreed Rate | `agreed_rate` | No | 0 or more, at most 2 decimal places, no currency symbol |
| Work Start Date | `work_start_date` | No | Australian `DD/MM/YYYY` (day/month/year), or an Excel date cell |
| Work End Date | `work_end_date` | No | As above, not before the start date |
| Expected Pay Cycle | `expected_pay_cycle` | No | Free text, up to 50 characters |
| PS Code | `ps_code` | No | Text, up to 50 characters |
| Chartfield | `chartfield` | No | Text, up to 100 characters |

An unknown, repeated or missing required header rejects the whole file (422, the column named in `error.fields`). Extra columns are never silently dropped.

### Payment Reference

- It identifies one payment obligation and is **unique within the Operations team**, whoever uploads it, in whichever batch or file format.
- It is canonicalised by removing spaces at the ends only. Letter case, leading zeros, inner spaces and punctuation are kept (`" pay-007/a "` becomes `pay-007/a`). Since Phase 3 (R05, canonical version 2) the reference is the source system's identifier; version 1 imports stored it upper-cased.
- References that differ **only by letter case** are never two obligations: a row matching an earlier import or Payment ID that way is a `conflict` with an `identity_note`, rows in one file that differ only by case need a choice, and a case-insensitive unique index protects concurrent confirmations. An earlier, upper-cased (version 1) import is matched the same way, so it is reported, not duplicated.
- It is not the Case's Payment ID (`AEA-2026-000041`), which the server generates.
- Two payments under the same SOW need two references; the SOW Reference is never a duplicate key.

### Values

- A blank optional value means "not provided" and is stored as null, never 0. A real `0` stays 0.
- Numbers must be plain decimals (`12`, `12.5`, `12.50`). `12.345` is rejected, not rounded; `12.500` is accepted as `12.50`. Negative numbers, `1e3`, currency symbols and thousands separators are rejected. A value too large for the field (for example 27 digits) is a row error.
- Dates are Australian `DD/MM/YYYY` text or Excel date cells. `03/04/2026` always means 3 April 2026. Legacy `YYYY-MM-DD` text remains accepted for earlier templates and email intake. Other text formats, impossible dates, numbers, date-times with a time, and dates before 1900 are rejected; US month/day ordering is never guessed. API values, canonical snapshots and hashes still use ISO dates, so equivalent Australian, legacy ISO and Excel dates match the same original import without a canonical-version change. The preview displays calendar dates as `DD/MM/YYYY` and retains the original file value for audit. 1 January to 28 February 1900 remain valid in all supported formats.
- Values must pass the same rules as `POST /api/cases`.

### Limits

| Limit | Value |
| --- | --- |
| Data rows per file | 100 non-empty rows, excluding the header; blank rows are ignored. The 101st row rejects the file (413), it is never truncated |
| File size | 1 MiB (413) |
| Preview lifetime | 24 hours, then the batch is `expired`: still readable, no longer confirmable |
| XLSX container (technical) | At most 200 ZIP parts, 10 MiB uncompressed, 4 MiB per part, 1000 merged cells in total per worksheet. All checked before openpyxl loads the worksheets |

## 5. File formats

### Choosing the format

The file is sent as the raw request body (not multipart):

```http
POST /api/case-imports/preview
X-CSRF-Token: <value of the CSRF cookie>
Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet
X-File-Name: Q4%20payments.xlsx

<the bytes of the file>
```

In the browser: `fetch(url, {method: "POST", body: file, headers: {"Content-Type": file.type || "application/octet-stream", "X-File-Name": encodeURIComponent(file.name), "X-CSRF-Token": token}})`.

- The extension in `X-File-Name` decides the format: `.csv` or `.xlsx`. Any other extension (`.xls`, `.xlsm`, `.ods`, ...) returns 415 `IMPORT_UNSUPPORTED_TYPE`. Without a name, `Content-Type` decides.
- `Content-Type` must be `text/csv`, `application/csv`, `application/vnd.ms-excel` (what Windows browsers send for .csv), the XLSX type above, or `application/octet-stream`; anything else is 415.
- The content must match: a workbook named `.csv`, a CSV named `.xlsx`, a legacy or password-protected workbook, a macro workbook or a damaged file (including a part with a bad CRC) is rejected (422) with a message saying how to save the file correctly.

### CSV

- UTF-8, with or without a byte-order mark; comma-separated; the header on the first line.
- Quotes are parsed strictly: an unclosed quote, or text after a closing quote, rejects the file and nothing is saved.
- Any NUL character rejects the file before a value is looked up or stored.
- A record with more values than the header (other than empty trailing values) or fewer values is an invalid row.
- **Numbering:** `row_number` is the CSV record number, the header being record 1. A quoted value spanning several lines is one record, so a record can start on a later physical line. `location` shows both when they differ, e.g. `Record 4 (line 5)`. Blank records are skipped but keep their number, so later numbers still match the file.

### XLSX

- Data is read from the visible sheet named **Cases**: headers in row 1, data from row 2. An optional **Instructions** sheet is never imported. Sheet names must match exactly, ignoring case only: `" Cases "` with spaces is an unexpected sheet. Any other sheet, or a missing or hidden Cases sheet, rejects the file. The active sheet is never guessed and sheets are never combined.
- Values are read as stored, not as displayed: `12.345` formatted to show `12.35` still fails the two-decimal rule.
- Identifier columns (Payment Reference, SOW Reference, PS Code, Chartfield) and the other text columns must be text cells. A number in an identifier column is a row error, because leading zeros may already be lost. The template formats these columns as Text.
- Hours and rates may be number cells or decimal text. Dates may be date cells (1900 or 1904 date system, no time zone shift) or `YYYY-MM-DD` text; a plain number, a time other than midnight, an invalid serial or a date before 1900 is a row error. Serial 60 in the 1900 date system is Excel's 29 February 1900, which never existed: the reader sees the raw serial before conversion and makes it a row error, while serials 1 to 59 (1900-01-01 to 1900-02-28) and 60 in the 1904 date system stay valid.
- Formulas are never calculated and cached results are never trusted: a formula cell is a row error ("paste the values only"). Excel error cells (`#N/A`) are row errors. Text that only starts with `=` is ordinary text. External links are not loaded.
- A hidden header row, a hidden row or column that contains data, an active filter, or merged cells reject the file, so only what the user sees is imported. An empty hidden row or a filter button without criteria is fine.
- Only real data counts towards the 100 rows; rows that only have formatting are ignored.
- `row_number` is the Excel row; `location` is `Cases row 7`; `cell_refs` gives each field's cell, e.g. `"approved_hours": "Cases!E7"`.
- The ZIP container is checked before openpyxl loads the workbook (section 4 limits). The worksheets to check are found the same way openpyxl finds them (its own reader resolves the workbook's relationships), and each one is parsed with an XML parser (DTDs and entity expansion forbidden) that detects UTF-8 and UTF-16 with or without a byte-order mark, exactly as openpyxl does. Quoting, spacing, character references, the encoding or an unusual part path therefore cannot hide a large merge. openpyxl itself also parses with entity expansion disabled.

Equivalent CSV and XLSX rows give the same canonical values and the same content hash. File name, format, sheet and position are not part of the content.

## 6. Row outcomes

| `status` | Meaning | `selectable` | `selected_by_default` |
| --- | --- | --- | --- |
| `ready` | Valid and new | yes | yes |
| `choice_required` | Valid, but other valid rows in this file have the same Payment Reference with different content. See `conflict_group_id` | yes | **no** |
| `duplicate` | Same reference and same content as an earlier row in this file, or as the original import of that reference | no | no |
| `conflict` | Same reference as an earlier import, different content. An import never overwrites a Case | no | no |
| `invalid` | Field errors, see `errors` | no | no |

Rules:

- Only valid rows take part in duplicate and conflict checks; an invalid row never becomes "the first row".
- **In-file repeats:** the first row with a given reference and content is the candidate; identical later rows are `duplicate` with `matches.row_id` pointing at it.
- **In-file conflicts:** when the candidates for one reference differ, all of them are `choice_required` in one conflict group, listed in `conflict_groups`. None is selected by default: the user chooses one, or excludes the whole group. The first row never wins automatically. There is no inline editing; to correct a value, exclude the row, fix the file and upload it later.
- **Earlier imports:** if the reference was imported before (by anyone in the team), every row is compared with the **immutable snapshot of that original import**, not with the current Case. The same content is `duplicate` (skipped); different content is `conflict`. Example: imported with hours 10, later edited on the Case to 12. Uploading 10 again is a duplicate and the Case keeps 12; uploading 11 is a conflict and changes nothing. `matches.case_id` and `matches.payment_id` name the Case.
- A previewed batch does not reserve its references: two batches can preview the same reference, and the one confirmed second will see the first as an earlier import (section 9).
- The counts always add up to `row_count`.

## 7. Preview response

`201 Created`, shortened from [example-preview-xlsx.json](case-import/example-preview-xlsx.json):

```json
{
  "id": "00000001-0000-4000-8000-000000000000",
  "status": "previewed",
  "file_name": "example-cases.xlsx",
  "file_format": "xlsx",
  "file_sha256": "ea59...442e",
  "preview_version": 1,
  "row_count": 6,
  "counts": {"ready": 2, "choice_required": 2, "duplicate": 1, "conflict": 0, "invalid": 1},
  "conflict_groups": [
    {
      "group_id": "00000002-0000-4000-8000-000000000000",
      "payment_reference": "PAY-2026-0103",
      "row_ids": ["00000003-0000-4000-8000-000000000000", "00000004-0000-4000-8000-000000000000"],
      "row_numbers": [5, 6]
    }
  ],
  "rows": [
    {
      "row_id": "00000006-0000-4000-8000-000000000000",
      "row_number": 3,
      "location": "Cases row 3",
      "cell_refs": {"payment_reference": "Cases!A3", "subject": "Cases!B3", "...": "..."},
      "payment_reference": "PAY-2026-0102",
      "status": "ready",
      "selectable": true,
      "selected_by_default": true,
      "conflict_group_id": null,
      "original": {"payment_reference": " pay-2026-0102 ", "approved_hours": "7.5", "work_start_date": "2026-10-05 00:00:00", "...": "..."},
      "values": {"payment_reference": "pay-2026-0102", "approved_hours": "7.50", "work_start_date": "2026-10-05", "...": "..."},
      "normalizations": [
        {"field": "payment_reference", "reason": "Removed spaces at the start or end."},
        {"field": "approved_hours", "reason": "Written with two decimal places."},
        {"field": "work_start_date", "reason": "Read from an Excel date cell."}
      ],
      "errors": {},
      "matches": null,
      "case_id": null
    }
  ],
  "created_by_user_id": "00000000-0000-4000-8000-000000000001",
  "created_at": "2026-10-07T00:00:00Z",
  "expires_at": "2026-10-08T00:00:00Z",
  "confirmed_by_user_id": null,
  "confirmed_at": null,
  "result": null
}
```

| Field | Meaning |
| --- | --- |
| `row_id` | Stable ID of the row in this batch. Confirmation refers to rows only by this ID |
| `row_number`, `location`, `cell_refs` | Where the row is in the file (section 5) |
| `original` | What the file held for each field, as text (`null` when the column is absent or the cell empty) |
| `original_kinds` | The cell type each non-empty value was read as: `text` (always for CSV), `number`, `date`, `boolean`, `formula` or `error` |
| `values` | Canonical values that confirmation would create (API formats: decimals as strings with two places, ISO dates). For invalid rows, the trimmed text as typed |
| `normalizations` | Every automatic change between `original` and `values`, with a reason. These are applied automatically; there is no per-cell acceptance step |
| `errors` | Field errors, keyed by field (`row` for a CSV record with the wrong number of values). Messages never echo the submitted value |
| `matches` | For `duplicate` and `conflict`: the earlier row (`row_id`, `row_number`) or the imported Case (`case_id`, `payment_id`) |
| `case_id` | Set by confirmation for each row that created a Case |
| `preview_version` | Version of the stored preview. Confirmation must send it back |
| `canonical_version` | Version of the canonical row rules this preview used (section 10) |
| `status` | `previewed`, `expired` (worked out from `expires_at` when read) or `confirmed` |
| `result` | `null` until confirmation (section 9) |

Preview stores the batch and its canonical rows (the server-side snapshot used by confirmation) in one transaction. It creates no Case and adds nothing to any Case history. A file with no selectable rows is still previewed, so users can see every problem.

Never upload the file again to recover from a lost response: read the batch with `GET /api/case-imports/{import_id}`.

## 8. Errors

Shared error format, as in cases-api.md section 9. Row problems are not errors: they are rows in a successful preview.

| Status | `code` | Meaning |
| --- | --- | --- |
| 401 | `UNAUTHENTICATED` | Not signed in, or the session expired or was revoked |
| 403 | `FORBIDDEN` | No `operations` capability |
| 403 | `ORIGIN_DENIED`, `CSRF_FAILED` | Write without the allowed origin or CSRF proof |
| 404 | `NOT_FOUND` | The batch does not exist or belongs to another team |
| 413 | `IMPORT_TOO_LARGE` | More than 100 data rows or more than 1 MiB. Split the file |
| 415 | `IMPORT_UNSUPPORTED_TYPE` | Not a .csv or .xlsx upload |
| 422 | `IMPORT_FILE_INVALID` | The whole file is unusable; `error.fields` says what to fix (see below) |
| 422 | `VALIDATION_ERROR` | Invalid confirm body, unknown/foreign IDs, ineligible rows or repeated choices |
| 409 | `IMPORT_CHOICE_REQUIRED` | Resolve every conflict group; `error.group_ids` lists the unresolved groups |
| 409 | `IMPORT_SELECTION_CHANGED` | Already confirmed with different choices; read the result, then upload a new file for remaining rows |
| 409 | `IMPORT_PREVIEW_STALE` | Preview version, canonical rules or selected references changed; preview again |
| 409 | `IMPORT_EXPIRED` | Unconfirmed preview reached its 24-hour expiry; preview again |
| 503 | `SERVICE_UNAVAILABLE` | Service/database failure. After confirm, GET the same batch first: the commit may have succeeded even if its acknowledgement was lost |

`IMPORT_FILE_INVALID` field keys: `file` (encoding, quotes, NUL, empty file, damaged, password-protected, macro or legacy workbook, hidden, filtered or merged data, data without a header), `columns.<field or header>` (unknown, repeated or missing columns), `sheets` or `sheets.<name>` (missing Cases sheet, unexpected sheet). Example: [example-file-error.json](case-import/example-file-error.json).

## 9. Confirmation (S2-06, !48)

Implemented in !48 on the shared !47 schema and canonical version 1. This is the backend contract for !49/!50 integration; browser acceptance remains a separate check.

```http
POST /api/case-imports/{import_id}/confirm
X-CSRF-Token: <value of the CSRF cookie>
Content-Type: application/json

{
  "preview_version": 1,
  "excluded_row_ids": ["00000006-0000-4000-8000-000000000000"],
  "group_choices": [
    {"group_id": "00000002-0000-4000-8000-000000000000", "row_id": "00000003-0000-4000-8000-000000000000"}
  ]
}
```

- `excluded_row_ids`: `ready` rows the user unticked. Every other `ready` row is created.
- `group_choices`: exactly one entry per conflict group. `row_id` is the chosen candidate, or `null` to exclude the whole group. A missing group means "unresolved" and blocks confirmation (409 `IMPORT_CHOICE_REQUIRED`, naming the groups).
- All three body fields are required. Send empty arrays when there are no exclusions or groups. `preview_version` is a positive integer, not a string or boolean. IDs must be UUIDs; duplicate row/group IDs, replacement Case data and extra fields are rejected (422 `VALIDATION_ERROR`). A group candidate cannot appear in `excluded_row_ids`; exclude it through the group's explicit `null` choice.
- The server checks session, team, expiry, `preview_version` and that the batch's `canonical_version` is the current one (otherwise 409 `IMPORT_PREVIEW_STALE`: preview again), that every ID belongs to this batch and has the right status, and takes no row data from the client. Unknown or foreign IDs are 422.
- Before creating, it re-checks each selected reference against `case_import_references`. If another batch was confirmed meanwhile, nothing is created: 409 `IMPORT_PREVIEW_STALE`, preview again.
- In one transaction: create each Case (`source: "csv_import"`, owner and creator = confirming user) with its `case.created` history event; insert one `case_import_references` row per Case with the row's `payment_reference`, `canonical_version`, `content_sha256` and `canonical` payload as the snapshot; set `case_import_rows.case_id`; set the batch `confirmed` with `confirmed_by_user_id` and `confirmed_at`. Commit once.
- Every row then has one final outcome, `created + skipped + rejected = row_count`. Zero created is a valid, completed result.
- Confirming again with the same choices returns the committed result and creates no new Cases or history, even after preview expiry or a canonical-version change. Decision array order does not matter. Different choices on a confirmed batch return 409 `IMPORT_SELECTION_CHANGED`; the user uploads a new file. Authorization and `preview_version` are still checked on replay.

### Response and per-row outcomes

Success is **200** with the same `ImportBatchOut` shape as GET: `status: "confirmed"`, actual `confirmed_by_user_id`, server `confirmed_at`, created row `case_id` links and a non-null `result`. The preview counts, statuses, conflict groups and diagnostics remain the original preview; use `result.rows` for final outcomes and disable confirmation once the batch is confirmed.

`result` contains `created`, `skipped`, `rejected`, `updated` (always 0), `cases` (created Case links in source order) and `rows` (one outcome per input record, also in source order):

| Outcome | Reason | Meaning |
| --- | --- | --- |
| `created` | `CREATED` | Selected row created a Case |
| `skipped` | `DUPLICATE` | Identical content in this file or a prior successful import |
| `skipped` | `USER_EXCLUDED` | User unticked a ready row or explicitly excluded its whole group |
| `skipped` | `NOT_SELECTED` | Another candidate in this group was chosen |
| `rejected` | `CONFLICT` | Content differs from the original historical import |
| `rejected` | `INVALID` | Validation errors; see the original row's `errors` |

Each outcome carries `row_id`, `row_number`, `location`, `payment_reference`, `outcome`, `reason`, `case_id` and `payment_id`. The last two identify the created or matching Case where one exists; they are null for exclusions, invalid rows and an in-file duplicate whose original candidate was not created. A duplicate never creates a Case on its own. `result.cases` contains only created Cases, each with `row_id`, `row_number`, `case_id` and `payment_id`.

Concrete synthetic API examples for frontend and acceptance work are in [confirmation-examples.json](case-import/confirmation-examples.json): requests and response excerpts for selection, unresolved groups, changed selection, all-excluded completion, expiry and stale-reference recovery. They were captured through the authenticated test API; successful responses omit unchanged preview fields, and the identifiers are illustrative.

### Transactions, recovery and schema review

Confirmation locks the batch before reading its rows. That serializes same-batch requests across colleagues: the first accepted decision wins, an identical retry returns its result, and a different decision returns a conflict. GET also holds the batch lock while building the response so it cannot mix a previewed batch with newly created row links.

For different batches, selected Payment References are checked before writing and inserted in a common order. The database's unique team/reference constraint settles races. A collision rolls back **all** Cases, reference snapshots, row links, history and batch state from the losing transaction and returns `IMPORT_PREVIEW_STALE`, including when the competing content is identical. Unrelated database errors remain service errors. No internal retry proceeds after releasing the authentication lock.

The !47 schema at `89dce4a` supplies the required storage without another migration: the immutable preview plus `case_import_rows.case_id` records the accepted selection, including an excluded group with no created row. The committed batch actor/time and those links deterministically reconstruct the original result. Current Case business fields are never consulted for its content, and Payment IDs are immutable. Later uploads therefore compare with the successful reference's original versioned snapshot, preserving manual Case edits.

After a timeout or 503 from confirm:

1. GET `/api/case-imports/{import_id}` with the existing session, or sign in again if necessary.
2. If confirmed, show its result. Do not re-upload or silently submit a different selection.
3. If still previewed, retry the **same** version and choices. If expired/stale, start a new preview and review the new classification.

Tests in `test_case_import_confirm.py` and `test_case_import_selection.py` cover authenticated API use, cross-format immutable snapshots, current-team/capability boundaries, same-team takeover, zero creation, 100-row completion, rollback fault injection, lost commit acknowledgement and real PostgreSQL races. Migration coverage upgrades a database containing an existing Case and checks model/schema agreement. Parser fixes in !47 and browser integration in !49/!50 remain separate acceptance requirements.

## 10. Database

Migration `0010_case_imports` follows `0009_comment_reactions` (head of `main` on 19 Oct 2026):

| Table | Purpose | Written by |
| --- | --- | --- |
| `case_import_batches` | Team, uploader, file name, format and SHA-256, status, preview version, canonical version, row count, created and expiry time, confirmer and confirm time | Preview; confirm sets the confirmed fields |
| `case_import_rows` | UUID row ID, batch, row number, location, cell references, canonical Payment Reference, status; the canonical payload, its version and hash (valid rows only, enforced by a check constraint); original text and cell types, display values, normalizations, errors, conflict group, matched row or Case, created Case | Preview; confirm sets `case_id` |
| `case_import_references` | One row per imported Case: team, canonical Payment Reference, canonical version, content hash and snapshot (canonical payload) of the original import, Case, import row. Unique on team + reference, and on Case | Confirm only; read by preview |

- References are stored canonical (`template.canonical_reference`), so the unique constraint also catches case and spacing variants. The tables are new: no existing record carries a reference, so there is nothing to merge. `tests/test_case_imports_migration.py` upgrades a database that already holds Cases, checks they are unchanged, checks the constraint and downgrades.
- The snapshot is never updated after the import; manual edits change only the Case.

### Canonical row contract (version 1)

Both readers produce typed raw cells; one shared validation turns each record into a **canonical payload**. Preview stores it, duplicate detection compares it, and confirmation creates the Case from it and keeps it as the snapshot. The client never rebuilds it: confirmation takes row IDs and choices only.

```
file reader (csv module / openpyxl) -> RawRecord (typed cells) -> template.validate() -> canonical payload
```

Payload (`template.canonical_payload`), with the worked example from !47:

```json
{
  "canonical_version": 2,
  "payment_reference": "PAY-001",
  "case": {
    "subject": "Consulting payment",
    "description": "October consulting work",
    "business_reference": "SOW-014",
    "approved_hours": "12.50",
    "agreed_rate": "85.00",
    "work_start_date": "2026-10-01",
    "work_end_date": "2026-10-15",
    "expected_pay_cycle": null,
    "ps_code": "0012",
    "chartfield": null
  }
}
```

| Rule | Detail |
| --- | --- |
| Fields | All ten Case fields are always present; blank cells and missing columns are both `null` |
| Payment Reference | Trimmed only; letter case, inner spaces, punctuation and leading zeros kept (version 2) |
| Text and identifiers | Trimmed; identifiers must be text cells in XLSX, so leading zeros survive |
| Hours and rates | Strings with exactly two decimals (`"20"`, `"20.0"`, Excel `20` all become `"20.00"`). More than two decimals is an error, never rounded |
| Dates | `YYYY-MM-DD` text or an Excel date cell (a time other than midnight is an error) |
| Not in the payload | File name, format, sheet, row and cell positions, uploader, original text and types, normalizations, errors, conflict group, selection |
| Invalid rows | No payload, version or hash; only diagnostics |

**Hash input.** `content_sha256 = SHA-256(canonical JSON of the payload)`. Canonical JSON is produced by the [`rfc8785`](https://github.com/trailofbits/rfc8785.py) package (JSON Canonicalization Scheme, RFC 8785): keys sorted, no whitespace, UTF-8, and NaN or Infinity raise an error. The payload only holds strings, `null` and one small integer, so no number formatting is involved. The example above serialises to:

```
{"canonical_version":2,"case":{"agreed_rate":"85.00","approved_hours":"12.50","business_reference":"SOW-014","chartfield":null,"description":"October consulting work","expected_pay_cycle":null,"ps_code":"0012","subject":"Consulting payment","work_end_date":"2026-10-15","work_start_date":"2026-10-01"},"payment_reference":"PAY-001"}
```

SHA-256: `1ff79a5f4b2efade6841b2cb54a46469a8e3f9fe41aeb2fd9ebd100385ca4b97`. `tests/test_case_import_canonical.py` checks this vector, so any change to fields or serialisation fails a test.

**Finding the obligation.** Rows are matched by team + canonical Payment Reference (backed by the unique constraint, which also protects concurrent confirmations; the hash is not a lock), then the row hash is compared with the hash of the original successful-import snapshot.

**Versions.** `CANONICAL_VERSION` changes when a field or a normalisation rule changes. Version 2 (Phase 3) stopped upper-casing the Payment Reference; a version 1 snapshot upgrades unchanged, so an exact repeat of an upper-cased reference is still a duplicate. Each batch, row and reference stores the version it was made with. When the version moves, `template.upgrade_snapshot()` must convert older snapshots; preview upgrades a stored snapshot and hashes it again before comparing, so a version change alone never turns a genuine repeat into a conflict. A snapshot with an unknown version is an error, never a silent mismatch.

**Equivalence tests** (`tests/test_case_import_canonical.py`): reordered and differently-cased headers, blank versus missing optional columns, decimal and date representations, CSV versus XLSX numbers and dates, a CSV import uploaded again as XLSX (duplicate), and a simulated version 2 upgrade.

## 10a. Third-party libraries and licences

We reuse libraries instead of writing our own parser or serialiser. All are permissive and compatible with each other; each is a normal dependency in `pyproject.toml`, not copied source code.

| Need | Library | Licence | Why |
| --- | --- | --- | --- |
| CSV | Python `csv` module (standard library) | PSF-2.0 | Strict quoting errors, no extra dependency |
| XLSX | [openpyxl](https://foss.heptapod.net/openpyxl/openpyxl) 3.1 (+ et_xmlfile) | MIT | Reads real cell types and sheet settings without evaluating formulas |
| Safe XML for XLSX | [defusedxml](https://github.com/tiran/defusedxml) 0.7 | PSF-2.0 | openpyxl uses it automatically against XML entity attacks |
| Canonical JSON | [rfc8785](https://github.com/trailofbits/rfc8785.py) 0.1.4 (Trail of Bits) | Apache-2.0 | Implements RFC 8785; no dependencies |
| Row rules | pydantic (already used for `CaseCreate`) | MIT | Same rules as manual Case creation |

Considered and not used: **frictionless** (MIT, but brings about 20 dependencies, including `text-unidecode`, which is GPL or Artistic licensed, and its own schema format), **pandera** and **pandas** (heavy, and pandas guesses types: it would turn `0012` into `12`), **tablib** and **pyexcel** (MIT/BSD, but they hide cell types we need to reject formulas and keep identifiers as text), **canonicaljson** (Apache-2.0, Matrix's own format rather than RFC 8785). Apache-2.0 asks that its licence and NOTICE stay with redistributed copies; installing it from PyPI keeps them in the package.

## 11. User guide input (for !50 and the release manual)

Plain-language points for the English user manual:

1. Download the CSV or Excel template. Keep the header row; fill one payment per row, at most 100 rows.
2. Give every payment its own Payment Reference and keep using the same reference for that payment. Two payments under one SOW need two references.
3. Leave unknown values blank. Do not type 0 unless the value really is zero.
4. In Excel: keep the data on the Cases sheet, do not hide, filter or merge anything, enter values rather than formulas, and keep the reference columns formatted as Text.
5. Upload the file. The preview shows every row: ready rows are ticked, automatic changes are listed, and problems are explained with the row number (and cell, for Excel).
6. Rows marked "choose one" share a Payment Reference but differ: tick the right one or exclude the group.
7. Duplicates are skipped and rows that conflict with an earlier import are not imported; existing Cases are never changed by an import. Fix the file and upload again if needed.
8. Confirm to create the ticked rows. If the page times out, open the import again instead of uploading the file again.

## 12. Open questions

| Question | Current decision | Who |
| --- | --- | --- |
| Frontend verification of selection and recovery behavior | Section 9 is exercised by non-skipped real-backend browser tests in !49; independent QA/manual and customer acceptance remain separate | the access maintainer, the interface developer, the integration maintainer |
| Shared schema and canonical contract (section 10) | !48 consumes version 1 from the repaired !47. Merge revision `0012_merge_imports_ea` joins import and EA history, with populated-database upgrade regressions for either or both prior branches | the case maintainer, the access maintainer |
| Reference length | 100 characters, as other identifiers | Team |
| Should a reference also be unique against manually created Cases? | No: manual Cases have no Payment Reference | Team |
