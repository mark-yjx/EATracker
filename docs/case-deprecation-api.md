# Deprecated Cases, completed history and the import core

**Owner: the case maintainer · Task: EA-57 (!71) · Reviewer: the rules maintainer · Consumers: EA-55 (01), 56 (02), 58 (04), 59 (05)**

Deprecation is soft deletion: a Deprecated Case keeps its business stage, evidence and history permanently and only leaves ordinary work. There is no purge, no hard delete and no restore. Supervisors can still read Deprecated Cases and query completed Cases by the date they were paid. This document builds on [cases-api.md](cases-api.md): same sessions, CSRF, team scope, error format and transactions. All sample data is synthetic.

## 1. Decisions (27 October 2026, owner; not client-confirmed)

| Topic | Decision |
| --- | --- |
| Who can deprecate | Owner decision, **29 October 2026**: same-team `operations` + `case_supervisor` may execute with a required reason. Explicit `operations` + `case_deprecator` remains supported. `account_admin` / `ea_rule_admin` alone grant no Case access. No account capability is automatically added. |
| Who can read a Deprecated Case | Supervisors (`case_supervisor` with `operations`) of the same team. Everyone else gets `404`, as for another team's Case |
| Writes | Every write to a Deprecated Case returns `404 NOT_FOUND`, for everyone. The record is read-only |
| Reason | Required, 1–1000 nonblank characters, retained in the Case and audit event |
| Repeats | Returns the same acknowledgement and adds no history event; does not return retained Case contents |
| Restore | Not supported. Not to be inferred from soft deletion |
| Completed history | Paid and Reconciled Cases, filtered on **`paid_at`**: the instant the Case last moved into Paid |

## 2. Endpoints

| Method | Path | Who | Purpose |
| --- | --- | --- | --- |
| POST | `/api/cases/{case_id}/deprecate` | `case_supervisor` or `case_deprecator`, with team Operations | Mark the Case Deprecated |
| GET | `/api/cases/deprecated` | `case_supervisor` | List the team's Deprecated Cases |
| GET | `/api/cases/completed` | `case_supervisor` | List completed Cases by paid date |
| GET | `/api/cases/{case_id}` and its reads | `case_supervisor` for a Deprecated Case | Details, history, blockers, actions, comments, calculations, evidence, reconciliation, payroll assignment |

Writes need the usual allowed origin and `X-CSRF-Token`.

## 3. Deprecate a Case

```http
POST /api/cases/41/deprecate
Content-Type: application/json

{"expected_version": 3, "reason": "Duplicate of an imported Case"}
```

`200 OK` returns only an acknowledgement, on both the initial request and retries:

```json
{"id": 41, "deprecated": true}
```

The first transition increases the stored Case version by one. A same-team Supervisor
can read the full Case through `GET /api/cases/41`, including `deprecated_at`,
`deprecated_by_user_id`, `deprecated_by_display_name`, `deprecation_reason`, and the
unchanged business stage. The separate deprecation capability does not grant read
access to those retained contents.

- The stage, blockers, current action, evidence, comments, calculations and reconciliation stay as they are.
- History gains one `case.deprecated` event: `changes = {"deprecated": {"old": false, "new": true}}`, `reason` = the required human-entered reason, actor and time from the server.
- A repeated request for an already Deprecated Case returns `200` with the same acknowledgement and the stored Case unchanged, whatever `expected_version` it sends, and records nothing. Concurrent requests are serialised by the Case row lock: exactly one event is written.

| Status | `code` | When |
| --- | --- | --- |
| 403 | `FORBIDDEN` | No `operations`, or neither `case_supervisor` nor `case_deprecator` |
| 404 | `NOT_FOUND` | Case unknown or in another team |
| 409 | `CASE_VERSION_CONFLICT` | Not yet Deprecated and `expected_version` is stale; `error.current` is the latest Case |
| 422 | `VALIDATION_ERROR` | `reason` missing, blank or over 1000 characters; missing `expected_version`; unknown fields |

## 4. Where Deprecated Cases appear

| Place | Deprecated Cases |
| --- | --- |
| `GET /api/cases`, `/summary`, `/attention` (Workspace and queues) | Excluded |
| Insights current workload (`GET /api/cases/insights` totals, owners, ages, stages, attention reasons) | Excluded |
| Insights history (processing activity, completion times) | Kept: historical activity and completion continue to use retained audit events and Case records, including Deprecated Cases. The selected date range affects history, not the current-work snapshot |
| `GET /api/cases/owners` | Their owners are still listed |
| Single-Case reads | Supervisors only |
| Import snapshots, duplicate/conflict links and confirmation replay | A batch linked to any Deprecated Case is Supervisor-only, including mixed batches; original rows remain retained |
| `GET /api/cases/deprecated` | Only these |
| `GET /api/cases/completed` | Excluded |

## 5. List Deprecated Cases

`GET /api/cases/deprecated?q=&limit=50&offset=0` returns `{items, total, limit, offset}` with full Case objects, most recently deprecated first. `q` matches Case number (`#12`), Payment ID, business reference, subject or imported Payment Reference, as in the Case list. `403 FORBIDDEN` without `case_supervisor`.

## 6. Completed Case history

`GET /api/cases/completed?paid_from=2026-10-01&paid_to=2026-10-31&q=&limit=50&offset=0`

```json
{
  "items": [{"id": 12, "stage": "Reconciled", "paid_at": "2026-10-06T03:00:00Z"}],
  "total": 1,
  "limit": 50,
  "offset": 0,
  "date_field": "paid_at",
  "timezone": "Australia/Sydney",
  "paid_from": "2026-10-01",
  "paid_to": "2026-10-31"
}
```

- **Completed** means stage `Paid` or `Reconciled`, not Deprecated.
- **`paid_at`** is set when the Case moves into Paid and cleared if it is moved back to an earlier stage; a later move into Paid sets it again. Moving on to Reconciled keeps it.
- `paid_from` and `paid_to` are optional `YYYY-MM-DD` **Australia/Sydney** calendar dates, both **inclusive**. They are converted to UTC Sydney midnights, so days of 23 or 25 hours at daylight-saving changes are exact. `paid_to` before `paid_from`, or a date whose Sydney boundary cannot be represented, returns `422`.
- Order: newest `paid_at` first, then Case number. Without a date filter, Cases whose paid date is unknown are listed last; with any date filter they are left out.
- Existing data: migration 0022 back-fills `paid_at` from audit history, using the latest recorded move into Paid. A Case without such an event (for example one seeded directly at a late stage) keeps `paid_at` `null` rather than a guessed date.
- `403 FORBIDDEN` without `case_supervisor`.

Insights' completion time (02) measures the move into Reconciled; this history uses the move into Paid, as the owner decided. The two are different measures by design.

## 7. Import core for the email intake (01)

The forwarded-email adapter reuses the CSV/XLSX import core instead of creating Cases itself:

```python
from app.modules.imports import service
from app.modules.imports.template import RawRecord

batch = service.preview_records(
    db,
    principal,              # the authorised Operations user doing the review
    records,                # list[RawRecord] read from the message or attachment
    source_name="Fwd: Leadership workshop payments",  # shown as the batch name
    source_sha256=digest,   # SHA-256 hex of the received content
    now=now,
)
```

- Rows get the same canonical validation, duplicate (`duplicate`) and conflict (`choice_required`) classification, 100-row limit and preview expiry as an upload. Nothing is created.
- The batch has `file_format: "email"` and is read and confirmed through the existing `GET /api/case-imports/{id}` and `POST /api/case-imports/{id}/confirm`. Confirmed Cases have `source: "email_import"`; their `case.created` history shows the import details as for CSV.
- A re-delivered message whose rows were already imported shows them as `duplicate` and not selectable, so duplicate delivery cannot create a second Case.
- Errors: no rows `422 IMPORT_FILE_INVALID`; more than 100 rows `413`. Attachments that are real CSV/XLSX files can still use `service.preview(data, file_name, file_format)`.
- The email adapter uses `preview_in_transaction` for CSV/XLSX attachments and human-reviewed CSV; `preview_records_in_transaction` supports already parsed rows. These variants flush without committing so provenance and preview commit together. Standalone `preview` and `preview_records` keep their existing single-commit behavior.
- Receiving mail, parsing bodies and PDFs, and the manual review state belong to 01. OCR is not implemented.

## 8. Migrations

| Revision | Change |
| --- | --- |
| `0021_case_deprecator_capability` | Adds `case_deprecator` to the capability check; grants nothing. Downgrade refused while held |
| `0022_case_deprecation` | Nullable `deprecated_at`, `deprecated_by_user_id`, `deprecation_reason`, `paid_at` on `cases`, indexes on `deprecated_at` and `paid_at`, `paid_at` back-fill. No Case is deprecated. Downgrade refused while any Case is Deprecated |
| `0023_import_email_format` | Allows `file_format = 'email'` on import batches |

The integrated single head is `0024_merge_intake_deprecation`, joining `0023_import_email_format` and `0021_email_intake`. Both original migration histories remain intact; upgrading from either head or the common base preserves existing records.

Grant the capability (development and demo, by the maintainer):

```bash
cd backend
uv run python -m app.modules.accounts.grant --username <existing account> --capability case_deprecator
```

## 9. Integration notes

- **04 (Case details):** show `deprecated`, `deprecated_at`, `deprecated_by_display_name`, `deprecation_reason` and the unchanged `stage`. Offer the action only when `GET /api/me` lists `operations` and either `case_supervisor` or `case_deprecator`. Use the acknowledgement to navigate back to the Workspace; a Supervisor can separately fetch the retained detail. Do not expect a full Case in the mutation response.
- **05 (Workspace):** ordinary lists already exclude Deprecated Cases. The Supervisor Deprecated view uses `GET /api/cases/deprecated`; completed history uses `GET /api/cases/completed` with the date semantics above.
- **02 (Insights):** current workload excludes Deprecated and Reconciled Cases through the shared attention query. Paid Cases remain in current workload until Reconciled, matching the existing definition of in-progress work; this does not mean payment is outstanding. Selected historical dates affect activity and completion only. Historical activity and completion include retained events for Deprecated Cases.
- **01:** the permission decision for `case_deprecator`, and the email adapter calling `preview_records`.

## 10. Verification

- `backend/tests/test_case_deprecator_capability.py`: grant command, migration grants nothing, downgrade guard.
- `backend/tests/test_case_deprecation.py`: capability, who and why, idempotency, stale version, team isolation, list exclusion (Workspace, attention, summary, Insights), Supervisor-only reads across Case modules, every write `404`, Deprecated list order and search; on PostgreSQL two concurrent deprecations write one event.
- `backend/tests/test_case_deprecation_migration.py`: no existing Case deprecated, `paid_at` back-fill rules, downgrade guard.
- `backend/tests/test_case_completed_history.py`: `paid_at` set, cleared and reset; completed list contents and order; inclusive Sydney dates at midnight and across the April 2027 daylight-saving change; invalid range.
- `backend/tests/test_case_import_email_core.py`: same validation as a file, nothing created before confirmation, `email_import` source, re-delivery shown as duplicate, row limits, migration 0023.

## 11. Open questions

| Question | Current answer | Who |
| --- | --- | --- |
| Who can execute deprecation? | Existing same-team Supervisors; separate executor grants remain optional | Owner decision, 29 October 2026 |
| Is restoring a Deprecated Case needed, and by whom? | Not supported | Client |
| Should Paid Cases count in current Insights workload? | Yes, under the existing definition: work remains in progress until Reconciled. This is separate from whether a payment is outstanding | Confirmed by existing Workspace/Insights semantics; 02 documents |
