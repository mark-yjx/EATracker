# Cases module API (payment cases)

**Owner: the case maintainer · Tasks: EA-22 (creation), EA-25 (list and detail), EA-27 (versioned update, external outcomes, blockers)**

This is the API contract for `backend/app/modules/cases`, for frontend integration and for reviewers. It builds on the authentication runtime described in [auth-api.md](auth-api.md) and on the conventions in the [backend guide](backend-guide.md). Where those documents are silent, the choice made here is a prototype decision and is listed under "Open questions".

The versioned second-person review threshold API and server-side evaluation are
documented separately in [review-policy-api.md](review-policy-api.md).

All sample data is synthetic.

The browser sends `expected_version` on blocker creation, editing and resolution as well as Case PATCH.
Blocker endpoints accept this optional positive integer for older client compatibility; when supplied,
they compare it while holding the Case lock and return `409 CASE_VERSION_CONFLICT` with the current
Case before any write if stale. After a lost acknowledgement, read the Case and history before retrying.

## 1. Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/cases` | Create a case (needs an `Idempotency-Key` header) |
| GET | `/api/cases` | List with search, filters and paging |
| GET | `/api/cases/summary` | Team-scoped total, stage distribution and blocked-case count |
| GET | `/api/cases/owners` | Distinct owners of this team's cases across all pages, including inactive owners; returns `[{user_id, display_name, active}]` sorted by name. Operations access required; no account-admin data. |
| GET | `/api/cases/{case_id}` | Case detail |
| PATCH | `/api/cases/{case_id}` | Versioned update: edit fields, move the stage, record an external outcome |
| GET | `/api/cases/{case_id}/history` | Change history, newest first |
| POST | `/api/cases/{case_id}/blockers` | Add a blocker |
| PATCH | `/api/cases/{case_id}/blockers/{blocker_id}` | Edit or resolve a blocker |
| POST | `/api/cases/{case_id}/blockers/{blocker_id}/withdraw` | The submitter withdraws a resolution that is waiting for Supervisor review (`expected_version`, `submission_id`, `note`); the blocker stays open and reports `resolution_status: "withdrawn"` |
| POST | `/api/cases/{case_id}/deprecate` | Soft-delete a case (`case_deprecator`); see [case-deprecation-api.md](case-deprecation-api.md) |
| GET | `/api/cases/deprecated`, `/api/cases/completed` | Supervisor lists of Deprecated and completed cases; see [case-deprecation-api.md](case-deprecation-api.md) |

Access rules, enforced on the server for every endpoint:

- A valid session cookie from `POST /api/auth/login` is required (401 `UNAUTHENTICATED` otherwise).
- The account needs the `operations` capability and a team (403 `FORBIDDEN` otherwise). `account_admin` alone gives no case access.
- Writes (POST and PATCH) also need the allowed `Origin` and the `X-CSRF-Token` header, as described in auth-api.md (403 `ORIGIN_DENIED` or `CSRF_FAILED` otherwise).
- A user only reaches cases of their own Operations team. A case of another team returns 404, exactly as if it did not exist.
- A Deprecated case is left out of every list and returns 404 to every write; only Supervisors of the team can still read it (EA-57).
- Colleagues in the same team share all cases. The owner records responsibility and never limits visibility.
- The acting user, team, owner and timestamps always come from the server session. Values supplied by the client are rejected or ignored.

Case and blocker IDs are integers. User and team IDs are UUIDs from the accounts tables.

## 2. Create a case

For the first Demo a case needs only a subject and a description. Everything else is optional and can be completed later with a versioned update (section 5).

The smallest valid request:

```http
POST /api/cases
Idempotency-Key: <unique-request-id>
X-CSRF-Token: <value of the CSRF cookie>
Content-Type: application/json

{
  "subject": "Marking - term 3",
  "description": "Assessment marking for the short course"
}
```

It returns `201` with the full case (section 3). Use the numeric `id` to call the detail and update endpoints, and show `payment_id` to the user.

A request can also supply any of the optional fields at creation:

```json
{
  "subject": "Leadership short course - delivery",
  "description": "Facilitation of the two-day programme",
  "business_reference": "SOW-2026-014",
  "approved_hours": "20",
  "agreed_rate": "300"
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `subject` | Yes | Short title of this payment obligation, 1 to 200 characters after leading and trailing spaces are removed |
| `description` | Yes | 1 to 2000 characters after leading and trailing spaces are removed |
| `business_reference` | No | Engagement or SOW reference, up to 100 characters |
| `approved_hours` | No | Decimal string, 0 or more, up to two decimal places |
| `agreed_rate` | No | Decimal string, 0 or more, up to two decimal places |
| `work_start_date`, `work_end_date` | No | `YYYY-MM-DD`; the end date cannot be before the start date |
| `expected_pay_cycle` | No | Free text |
| `ps_code`, `chartfield` | No | Free text; the format is not validated yet |

Rules:

- An optional field that is omitted, sent as `null`, or sent as an empty or blank string is treated as not supplied and saved as `null`. It never becomes 0.
- A real zero is a value: `approved_hours` or `agreed_rate` sent as `0` is saved and returned as `"0.00"`, not as `null`.
- A subject or description that is missing, `null` or blank is rejected (422) and nothing is created.
- Any field not in the table is rejected (422). The Payment ID, stage, owner, creator and timestamps are set by the server.
- A new case starts at `Requested`, and its creator is the first owner.
- Each payment obligation under the same engagement is created separately and gets its own Payment ID.

**Safe retries (frontend action needed):** generate a UUID when the form opens (for example `crypto.randomUUID()`), send it as `Idempotency-Key`, and reuse the same value for retries of that form.

| Situation | Response |
| --- | --- |
| New key | `201` with the new case |
| Same key, same data | `200` with the original case; nothing is duplicated. Omitted, `null` and blank optional fields count as the same data |
| Same key, different data | `409 IDEMPOTENCY_KEY_REUSED` |
| Key missing, or not 8 to 100 characters | `422` |

Keys are scoped to the signed-in user.

## 3. Case response

Create, detail, list and update all return the same shape:

```json
{
  "id": 1,
  "payment_id": "AEA-2026-000001",
  "subject": "Leadership short course - delivery",
  "description": "Facilitation of the two-day programme",
  "business_reference": "SOW-2026-014",
  "approved_hours": "20.00",
  "agreed_rate": "300.00",
  "work_start_date": null,
  "work_end_date": null,
  "expected_pay_cycle": null,
  "ps_code": null,
  "chartfield": null,
  "stage": "Requested",
  "allowed_next_stages": ["Approved"],
  "owner_user_id": "00000000-0000-4000-8000-000000000001",
  "owner_display_name": "Demo Ops A",
  "owner_active": true,
  "is_blocked": false,
  "open_blockers": [],
  "source": "manual_entry",
  "created_by_user_id": "00000000-0000-4000-8000-000000000001",
  "created_at": "2026-10-07T07:30:00.123456Z",
  "updated_at": "2026-10-07T07:30:00.123456Z",
  "version": 1
}
```

A case created from its subject and description alone returns every optional field as `null`:

```json
{
  "id": 2,
  "payment_id": "AEA-2026-000002",
  "subject": "Marking - term 3",
  "description": "Assessment marking for the short course",
  "business_reference": null,
  "approved_hours": null,
  "agreed_rate": null,
  "work_start_date": null,
  "work_end_date": null,
  "expected_pay_cycle": null,
  "ps_code": null,
  "chartfield": null,
  "stage": "Requested",
  "allowed_next_stages": ["Approved"],
  "owner_user_id": "00000000-0000-4000-8000-000000000001",
  "owner_display_name": "Demo Ops A",
  "owner_active": true,
  "is_blocked": false,
  "open_blockers": [],
  "source": "manual_entry",
  "created_by_user_id": "00000000-0000-4000-8000-000000000001",
  "created_at": "2026-10-07T07:31:00.123456Z",
  "updated_at": "2026-10-07T07:31:00.123456Z",
  "version": 1
}
```

- `business_reference`, `approved_hours`, `agreed_rate`, `work_start_date`, `work_end_date`, `expected_pay_cycle`, `ps_code` and `chartfield` can be `null` in every response: create, replay, detail, list, update and the `current` case of a version conflict. `null` means "not supplied yet". Show it as empty or unknown, never as 0.
- `id` is a number and identifies the case in URLs. `payment_id` is the identifier shown to users; it never changes.
- Money is a decimal string. Timestamps are UTC ISO 8601.
- `owner_user_id` matches `user.id` from `GET /api/me`. `owner_display_name` and `owner_active` are read from the accounts tables. Disabling an owner changes `owner_active` to false without changing the owner ID, case fields, version or attributed history. Show the inactive indicator beside that owner. Handover to another colleague is `POST /api/cases/{case_id}/transfer`, by a `case_supervisor`; each case also carries its stored `current_action`. Both are described in [case-handover-api.md](case-handover-api.md) (EA-48). The field appears in create, list, detail, update, replay and version-conflict responses.
- `allowed_next_stages` lists the stages the case can move to now, so the page only needs to offer these.
- `version` increases by 1 on every recorded change. Send it back when updating (section 5).

## 4. List

`GET /api/cases?q=&stage=&owner_user_id=&blocked=&limit=&offset=`

| Parameter | Notes |
| --- | --- |
| `q` | Case-insensitive search in Payment ID, `business_reference` and `subject`; up to 100 characters, matched literally. A case without a reference is still found by its Payment ID or subject |
| `stage` | A stage name from section 6 |
| `owner_user_id` | Owner's user ID (UUID) |
| `blocked` | `true` for cases with an unresolved blocker, `false` for cases without |
| `limit`, `offset` | Paging; `limit` defaults to 50 and is at most 200 |

Returns `{"items": [...], "total": 3, "limit": 50, "offset": 0}`, most recently updated first. `total` is the number of cases matching the filters within the caller's team. Blocked and stage are independent: a blocked case still shows the stage it is in.

### Workspace summary

`GET /api/cases/summary?q=&stage=&owner_user_id=&blocked=` uses the same
Operations-team authorization and filters as the list. It returns `total`,
`stage_counts` (all lifecycle stages, including zero counts) and `blocked_count`
(cases with at least one unresolved blocker, not the number of blocker records).
Search and owner filters affect every count. To keep filter cards useful, the
stage distribution omits the selected `stage` filter but retains `blocked`, and
`blocked_count` omits the selected `blocked` filter but retains `stage`. `total`
uses every supplied filter exactly as the list does. These facet rules do not
change the list's filtering behavior.

Example response:

```json
{
  "total": 3,
  "stage_counts": {
    "Requested": 1,
    "Approved": 1,
    "Submitted to HR": 0,
    "Payroll Processing": 0,
    "Paid": 1,
    "Reconciled": 0
  },
  "blocked_count": 1
}
```

## 5. Versioned update

```http
PATCH /api/cases/1
X-CSRF-Token: <value of the CSRF cookie>

{
  "expected_version": 1,
  "stage": "Approved",
  "outcome": {
    "source": "Email from programme director",
    "reference": "MSG-4471",
    "note": "Approved as per SOW"
  }
}
```

One request can combine any of the following.

| Change | Fields | Rules |
| --- | --- | --- |
| Edit or complete details | Fields from the table in section 2 | See "Field rules" below |
| Move the stage | `stage` | Must be one of `allowed_next_stages`; moving back one stage needs a `reason`; moving forward needs an `outcome` with `source` and `reference` in the same request (422 on `body.outcome` or `body.outcome.reference` otherwise) |
| Record an external outcome | `outcome.source` (required), `outcome.reference`, `outcome.note` | Only records the outcome. No payment is executed and no approver account is created |
| Reason | `reason` | Required when `approved_hours` or `agreed_rate` changes, or when the stage moves back |

Changing `approved_hours` or `agreed_rate` while the case is at Approved, Submitted to HR or Payroll Processing returns it to Requested in the same save, because the recorded approval covered the earlier terms. Sending another `stage` with such a change is refused (422 on `body.stage`).

- `expected_version` is required. Use the `version` the page received when it loaded the case.
- An update never changes the owner. A colleague can update a case owned by someone else.
- If any part of the request is invalid, nothing in the request is saved.

**Field rules**

| What is sent | Result |
| --- | --- |
| A field is not in the request | It keeps its saved value |
| An optional field is `null`, or an empty or blank string | It is cleared to `null` |
| `subject` or `description` is `null`, empty or blank | Rejected (422); these two cannot be cleared |
| `approved_hours` or `agreed_rate` is `0` | Saved as `"0.00"`. Zero is a value and is never read as "not supplied" |
| A value equal to the saved one, and nothing else | `400 NO_CHANGES` |

A case whose `business_reference` is still `null` is updated like any other: every other field, the stage and outcomes work without it.

**Completing a case later**

Details that were not known at creation are added with the same `PATCH /api/cases/{id}` and `expected_version`:

```http
PATCH /api/cases/2
X-CSRF-Token: <value of the CSRF cookie>
Content-Type: application/json

{
  "expected_version": 1,
  "business_reference": "SOW-2026-030",
  "approved_hours": "20",
  "agreed_rate": "300",
  "work_start_date": "2026-10-01",
  "work_end_date": "2026-10-31",
  "reason": "From the signed SOW"
}
```

```json
{
  "id": 2,
  "payment_id": "AEA-2026-000002",
  "subject": "Marking - term 3",
  "description": "Assessment marking for the short course",
  "business_reference": "SOW-2026-030",
  "approved_hours": "20.00",
  "agreed_rate": "300.00",
  "work_start_date": "2026-10-01",
  "work_end_date": "2026-10-31",
  "expected_pay_cycle": null,
  "ps_code": null,
  "chartfield": null,
  "stage": "Requested",
  "allowed_next_stages": ["Approved"],
  "owner_user_id": "00000000-0000-4000-8000-000000000001",
  "owner_display_name": "Demo Ops A",
  "owner_active": true,
  "is_blocked": false,
  "open_blockers": [],
  "source": "manual_entry",
  "created_by_user_id": "00000000-0000-4000-8000-000000000001",
  "created_at": "2026-10-07T07:31:00.123456Z",
  "updated_at": "2026-10-07T08:05:12.654321Z",
  "version": 2
}
```

- Completing details keeps the same case: `id`, `payment_id`, owner and stage do not change, and no blocker is created. Only `version` and `updated_at` move.
- `reason` is required whenever `approved_hours` or `agreed_rate` changes, including the first time a value replaces `null` and when a value is cleared.
- The change and its history event are saved together. History shows each completed field with `"old": null`.

**Version conflict (frontend action needed):** if someone else changed the case first, the request is refused with `409` and nothing is saved, including any valid part of it. For example, a colleague has already added the reference (the case is now at version 2) and this page still sends version 1:

```http
PATCH /api/cases/2

{"expected_version": 1, "ps_code": "PS76710"}
```

```http
HTTP/1.1 409 Conflict
Content-Type: application/json
```

```json
{
  "error": {
    "code": "CASE_VERSION_CONFLICT",
    "message": "This case was changed by someone else. Review the latest version, then try again.",
    "current": {
      "id": 2,
      "payment_id": "AEA-2026-000002",
      "business_reference": "SOW-2026-030",
      "ps_code": null,
      "version": 2,
      "...": "the rest of the latest case, in the shape of section 3"
    }
  },
  "request_id": "..."
}
```

`error.current` is the complete latest case. The page should keep the user's draft, show the latest values from `error.current`, and resubmit with the new `version` once the user confirms.

## 6. Stages

`Requested → Approved → Submitted to HR → Payroll Processing → Paid` (→ `Reconciled`)

- A case can move one step forward, or one step back with a reason (a correction).
- `Reconciled` cannot be set by hand. Reconciliation (EA-10) will control it.
- The policy is kept in one place, `backend/app/modules/cases/workflow.py`. No individual person's sign-off is hard-coded. **This is a prototype policy and still needs client confirmation.**

## 7. Blockers

A blocker is separate from the stage: adding, editing or resolving one never changes the stage. A case can have several blockers.

```http
POST /api/cases/1/blockers
{"description": "Waiting for the Salaries ticket number"}

PATCH /api/cases/1/blockers/3
{"description": "Waiting for HR to confirm the letter"}

PATCH /api/cases/1/blockers/3
{"resolved": true, "resolution_note": "Ticket received"}
```

- Blocker endpoints do not need `expected_version`.
- Every blocker change increases the case `version` by 1. The response includes `case_version`, the latest case version. A colleague who is editing the same case will get a version conflict on submit and see the new blocker state.
- A resolved blocker cannot be changed again (`409 BLOCKER_ALREADY_RESOLVED`). Add a new one if needed.

## 8. History

`GET /api/cases/{case_id}/history` returns an array of events, newest first:

```json
{
  "id": "5d2f6c1e-8a43-4b7e-9c15-0f3a2b6d7e81",
  "event_type": "case.outcome_recorded",
  "actor_user_id": "00000000-0000-4000-8000-000000000003",
  "actor_display_name": "Demo Ops B",
  "occurred_at": "2026-10-07T07:35:10.456789Z",
  "case_version": 2,
  "changes": {"stage": {"old": "Requested", "new": "Approved"}},
  "reason": null,
  "details": {"source": "Email from programme director", "reference": "MSG-4471", "note": "Approved as per SOW"}
}
```

Event types: `case.created`, `case.updated`, `case.stage_changed` (moves back), `case.outcome_recorded` (including forward moves, which carry their confirmation), `case.blocker_added`, `case.blocker_updated`, `case.blocker_resolved`, `case.blocker_resolution_withdrawn`.

- `id` is the UUID of the shared audit event. `case_version` is the case version that the event produced, and events are ordered by it.
- `changes` lists edited case fields and the stage as `{"old": ..., "new": ...}`; hours and rates are decimal strings. Resolving a blocker adds `"blocker_resolved": {"old": false, "new": true}`. `case.created` has empty `changes`.
- `details` holds the recorded outcome (`source`, `reference`, `note`) for `case.outcome_recorded`, and `{"blocker_id": ...}` for blocker events. New blocker events snapshot `blocker_description` in the immutable audit row. Addition records `changes.blocker_description` with an old value of null; edits record its previous and new text, including when editing and resolving together. Resolution without a text change retains both snapshots but omits an unchanged description from `changes`. Later edits cannot rewrite earlier text. Older events that did not snapshot descriptions remain unchanged; their missing old text cannot be reconstructed safely.

History is append-only. There is no endpoint to edit or delete it, a correction appears as a new event, and the database rejects UPDATE and DELETE on the audit table.

## 9. Errors

Errors use the shared format from auth-api.md: `error.code`, `error.message`, optional `error.fields`, and `request_id` beside `error`.

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Check the request fields.",
    "fields": {"body.approved_hours": "Enter a value of 0 or more."}
  },
  "request_id": "..."
}
```

`error.fields` maps a request location to a message for that field. Keys start with `body.`, `query.` or `header.` (for example `body.subject`, `query.owner_user_id`, `header.idempotency-key`). Messages are built from the validation rule only and never contain the submitted value.

Some errors add members to `error`: `current` on a version conflict, `allowed_next_stages` on a refused stage move.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `NO_CHANGES` | The request would not change anything |
| 401 | `UNAUTHENTICATED` | Not signed in, or the session is expired, revoked or its account is disabled |
| 403 | `FORBIDDEN` | Signed in, but without the `operations` capability |
| 403 | `ORIGIN_DENIED`, `CSRF_FAILED` | Write without the allowed origin or a valid CSRF proof |
| 404 | `NOT_FOUND` | The case or blocker does not exist, or belongs to another team |
| 409 | `CASE_VERSION_CONFLICT` | Version conflict; see `error.current` |
| 409 | `IDEMPOTENCY_KEY_REUSED` | The same key was used with different data |
| 409 | `BLOCKER_ALREADY_RESOLVED` | The blocker is already resolved |
| 422 | `VALIDATION_ERROR` | Field errors; see `error.fields` |
| 422 | `TRANSITION_NOT_ALLOWED` | Stage move not permitted; see `error.allowed_next_stages` |
| 503 | `SERVICE_UNAVAILABLE` | Database failure. Pre-commit failure rolls back all writes; if COMMIT acknowledgement is lost, re-read the case/history before retrying. Reuse the original creation Idempotency-Key |

## 10. Transactions and sessions

- Each request uses one database Session and one transaction. Authentication opens it and locks the account and session rows; the case change and its audit event are written in the same transaction. The service builds the response first and commits last, exactly once per write, and the write routes do not commit. Failure before commit, including while preparing the response, rolls back both business changes and the audit event. A connection failure while acknowledging COMMIT can leave the caller uncertain whether the whole transaction committed; re-read current state/history before resubmitting an update, and retain the original `Idempotency-Key` when retrying creation. A `503` never implies that partial business/audit writes are allowed, but does not prove that a commit failed.
- A committed case write counts as session activity. Reads do not extend the idle timeout, and a rejected write does not either.
- If the account is disabled or the session is revoked while a write is waiting, the write is refused and nothing is saved.

## 11. Run and test locally

Use Python 3.12 or 3.13. In the `backend` directory:

```bash
uv sync --locked
uv run pytest                                   # temporary SQLite database
TEST_DATABASE_URL=postgresql+psycopg://donut:local-development-only@localhost:55432/donut uv run pytest
uv run alembic upgrade head                     # creates the case tables (0003_cases)
```

The PostgreSQL run adds the row-locking and concurrent-edit tests that SQLite cannot exercise.

To try the API by hand, start the database and API (see auth-api.md), create a development account, then add synthetic cases for it:

```bash
uv run python -m app.modules.accounts.provision --username ops-a --display-name "Demo Ops A" --team "Demo team" --capability operations
uv run python -m scripts.seed_cases --username ops-a
```

`seed_cases` works only in the development environment, adds eight synthetic cases through the service layer, and adds nothing when run again.

Tests are in `backend/tests/test_cases_*.py`. Names start with the acceptance criterion they cover, for example `test_ac4_retry_with_same_key_returns_the_same_case`. `test_cases_sessions.py` covers the authentication integration.

## 12. Changes to shared code, and what is still interim

Changes made outside the cases module so that it could integrate:

| File | Change |
| --- | --- |
| `app/core/errors.py` | `ApiError` accepts optional `fields` and `details`. Validation messages are chosen by error type and still never echo input |
| `app/core/config.py` | New setting `payment_id_prefix` (`DONUT_PAYMENT_ID_PREFIX`, default `AEA`) |
| `app/modules/accounts/access.py` | New `AccountReader.display_names()` for owner and actor names |
| `app/main.py`, `alembic/env.py` | Register the cases router and models |
| `alembic/versions/0003_cases.py` | Tables `cases`, `case_blockers`, `idempotency_keys`, `payment_id_sequence`, with foreign keys to the accounts tables. It follows `0002_audit_events`, so there is one migration head |
| `alembic/versions/0004_optional_business_reference.py` | `cases.business_reference` becomes nullable. Existing cases and their references are kept. The downgrade refuses to run while any case has no reference |
| `tests/conftest.py` | Added signed-in session fixtures; existing fixtures are unchanged |
| `tests/test_auth.py` | The readiness test restores the current migration head instead of a fixed revision |

Audit integration (EA-28):

- Cases writes history through the shared `app/modules/audit` service: `append_event(db, principal, clock, ...)` with `entity_kind="case"`, the case ID as a string, the case's team, and before/after snapshots limited to the audit allow-list. Every snapshot includes `version`.
- The shared `audit_events` table is created once, by `0002_audit_events`. The interim audit table and model that this module used earlier are removed. A local database that was migrated with the earlier `0002_cases` revision must be recreated.
- Outcome fields map to `outcome_source`, `outcome_reference` and `external_outcome` (the note). Blocker events record `blocker_id`, `blocker_description`, `resolved`, `resolved_at` and `resolution_note`.

Still interim:

- **Workspace summary counts** (EA-26) are not part of this module.

## 13. Open questions

| Question | Current choice | Who should confirm |
| --- | --- | --- |
| Required fields at creation | For the first Demo: `subject` and `description` only. `business_reference` is optional and is completed later. The Jira story (EA-2) still lists the engagement or SOW reference as required; the production minimum field set needs client sample review | Client |
| Names of the optional fields | `approved_hours`, `agreed_rate`, `work_start_date`, `work_end_date`, `expected_pay_cycle`, `ps_code`, `chartfield` | the interface developer, the workflow developer, the rules maintainer |
| How the stage and external outcomes are updated | The guide's endpoint table has no separate stage endpoint, so both go through `PATCH /api/cases/{id}` | the workflow developer |
| Whether blockers need `expected_version` | They do not, but each change increases the case `version` | the workflow developer, the access maintainer |
| Payment ID format | `AEA-<year>-<6-digit sequence>` | Team |
| Permitted stage moves, and whether a case can move back | See section 6 | Client |
| Evidence required when recording an outcome | Only `source` is required | Client |
| Format of PS codes and Chartfields | Not validated | Client samples |
| Precision and limits for amounts | Hours `NUMERIC(10,2)`, rate `NUMERIC(12,2)` | the rules maintainer |
