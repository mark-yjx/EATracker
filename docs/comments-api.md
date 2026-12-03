# Case comments API

**Owner: the case maintainer · Story: EA-12 (comments with retained versions)**

This is the API contract for `backend/app/modules/comments`, for frontend integration and for reviewers. It builds on the cases module described in [cases-api.md](cases-api.md) and uses the same sessions, access rules, error format and transaction rules. Where the Story is silent, the choice made here is a prototype decision and is listed under "Open questions".

All sample data is synthetic.

## 1. Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/cases/{case_id}/comments` | Add a comment, or replace one of your own withdrawn comments |
| GET | `/api/cases/{case_id}/comments` | Comments of the case, oldest first, with paging |
| PATCH | `/api/cases/{case_id}/comments/{comment_id}` | Author only: correct the text or withdraw the comment |
| GET | `/api/cases/{case_id}/comments/{comment_id}/versions` | Every retained text of a comment and its withdrawal marker |

Access rules are those of the cases module:

- A valid session is required (401 `UNAUTHENTICATED`), with the `operations` capability and a team (403 `FORBIDDEN`). `account_admin` alone gives no access.
- Writes need the allowed `Origin` and the `X-CSRF-Token` header (403 `ORIGIN_DENIED` or `CSRF_FAILED`).
- Comments are shared by the colleagues of the case's Operations team. A case of another team returns 404 for every endpoint.
- Every colleague of the team can read comments and their versions. Only the author can correct or withdraw a comment.
- The author, the acting user and all timestamps come from the server session. Values supplied by the client are rejected.

Comment IDs are integers. There is no endpoint that replaces or deletes a comment or a version.

## 2. Comment response

```json
{
  "id": 12,
  "case_id": 3,
  "body": "Timesheet received from HR",
  "author_user_id": "00000000-0000-4000-8000-000000000003",
  "author_display_name": "Demo Ops A",
  "created_at": "2026-10-07T00:00:00Z",
  "updated_at": "2026-10-07T00:00:00Z",
  "version": 1,
  "is_edited": false,
  "is_withdrawn": false,
  "withdrawn_at": null,
  "replaces_comment_id": null,
  "replaced_by_comment_id": null
}
```

| Field | Meaning |
| --- | --- |
| `body` | The current text. `null` once the comment is withdrawn |
| `version` | Starts at 1 and increases with each correction and with the withdrawal. Send it back as `expected_version` |
| `is_edited` | The text was corrected at least once |
| `is_withdrawn`, `withdrawn_at` | The author withdrew the comment |
| `replaces_comment_id` | Set on a comment that replaces a withdrawn one |
| `replaced_by_comment_id` | Set on a withdrawn comment that has a replacement |

Comment text is plain text. The API stores and returns it exactly as typed and never interprets it as markup. **The frontend must render `body` as text** (for example as a React text node), never as HTML.

## 3. Add a comment

```http
POST /api/cases/3/comments
X-CSRF-Token: <value of the CSRF cookie>
Content-Type: application/json

{"body": "Timesheet received from HR"}
```

- `body` is required: 1 to 4000 characters after leading and trailing whitespace is removed. Line breaks and tabs are kept; other control characters are rejected.
- Returns 201 with the comment.
- Adding a comment does not change the case: the case version and the case history stay the same, so a comment never causes a case version conflict.
- This request is not idempotent. If the reply is lost, list the comments before sending it again.

## 4. List comments

```http
GET /api/cases/3/comments?limit=100&offset=0
```

Returns `{"items": [...], "total": 2, "limit": 100, "offset": 0}`, oldest first. `limit` is 1 to 200 (default 100). Withdrawn comments stay in their place with `body: null`, so the conversation keeps its order.

## 5. Correct or withdraw your own comment

```http
PATCH /api/cases/3/comments/12
X-CSRF-Token: <value of the CSRF cookie>
Content-Type: application/json

{"expected_version": 1, "body": "Timesheet received from Salaries"}
```

To withdraw, send `{"expected_version": 1, "withdrawn": true}`.

- `expected_version` is required. Send the `version` from the comment you last loaded.
- Send either a corrected `body` or `withdrawn: true`, not both.
- Returns 200 with the comment at its new version.
- A withdrawn comment cannot be changed again. To correct it, add a replacement (section 6).
- If the version is out of date (for example the author changed the comment in another tab), the server returns 409 `COMMENT_VERSION_CONFLICT` with the latest comment in `error.current` and saves nothing. Keep the user's draft, show the latest version and let them submit again.
- If the session has expired or was revoked, the server returns 401 and saves nothing. Keep the draft and offer sign-in.

## 6. Replace a withdrawn comment

```http
POST /api/cases/3/comments

{"body": "Corrected: received from Salaries", "replaces_comment_id": 12}
```

The replacement is a new comment with its own ID and version history. It is linked to the withdrawn comment in both directions (`replaces_comment_id` and `replaced_by_comment_id`). Only the author of the withdrawn comment can replace it, only on the same case, and only once.

## 7. Version history

```http
GET /api/cases/3/comments/12/versions
```

```json
[
  {
    "version": 1,
    "kind": "created",
    "body": "Timesheet received from HR",
    "actor_user_id": "00000000-0000-4000-8000-000000000003",
    "actor_display_name": "Demo Ops A",
    "occurred_at": "2026-10-07T00:00:00Z"
  },
  {
    "version": 2,
    "kind": "withdrawn",
    "body": null,
    "actor_user_id": "00000000-0000-4000-8000-000000000003",
    "actor_display_name": "Demo Ops A",
    "occurred_at": "2026-10-07T00:01:00Z"
  }
]
```

Oldest first. `kind` is `created`, `edited` or `withdrawn`. The text of a withdrawn comment stays readable here for every colleague of the team.

Versions are append-only. The application has no code path that changes or removes one, and the database rejects `UPDATE` and `DELETE` on `case_comment_versions` (and `TRUNCATE` on PostgreSQL), in the same way as `audit_events`.

## 8. Errors

Errors use the shared format described in cases-api.md section 9.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `NO_CHANGES` | The request would not change the comment |
| 401 | `UNAUTHENTICATED` | Not signed in, or the session is expired, revoked or its account is disabled |
| 403 | `FORBIDDEN` | Signed in, but without the `operations` capability |
| 403 | `COMMENT_NOT_AUTHOR` | Only the author can change, withdraw or replace this comment |
| 403 | `ORIGIN_DENIED`, `CSRF_FAILED` | Write without the allowed origin or a valid CSRF proof |
| 404 | `NOT_FOUND` | The case or comment does not exist, or the case belongs to another team |
| 409 | `COMMENT_VERSION_CONFLICT` | Version conflict; see `error.current` |
| 409 | `COMMENT_WITHDRAWN` | A withdrawn comment cannot be changed |
| 409 | `COMMENT_NOT_WITHDRAWN` | Only a withdrawn comment can be replaced |
| 409 | `COMMENT_ALREADY_REPLACED` | The withdrawn comment already has a replacement |
| 422 | `VALIDATION_ERROR` | Field errors; see `error.fields` |
| 503 | `SERVICE_UNAVAILABLE` | The change could not be saved; nothing was written, so the request can be retried |

The author check comes before the version check: a colleague who is not the author always gets `COMMENT_NOT_AUTHOR`.

## 9. Transactions

Each write is one transaction with one commit, on the Session that authentication opened. The comment row and its version row are saved together or not at all. The service builds the response first and commits last, so a `503` always means nothing was saved and the same request can be sent again with the same `expected_version`.

## 10. Database

Migration `0005_case_comments` follows `0004_optional_business_reference`, so there is one migration head, and adds:

| Table | Purpose |
| --- | --- |
| `case_comments` | Current state of each comment: case, author, current text, version, withdrawal time, link to the comment it replaces |
| `case_comment_versions` | Append-only: one row per text the comment has had, plus one for the withdrawal |

`alembic/env.py` imports the new models and `app/main.py` registers the router. No other shared code is changed.

## 11. Open questions

- **Comment length.** The limit of 4000 characters is a prototype value. The Story asks for the limit to be confirmed.
- **Completed and archived cases.** Comments are accepted at every stage, including Paid and Reconciled, and never reopen the case, as the Story's accepted defaults say. The Story also makes archived cases read-only; there is no archive state yet, so nothing enforces that.
- **Case history.** Comment changes are kept in `case_comment_versions` and are not written to `audit_events`, because comment fields are not on the audit allow-list and a comment does not change the case. To be confirmed with the access maintainer.
- **Retries.** Adding a comment has no `Idempotency-Key`. If duplicate comments after a lost reply become a problem, the cases module's key handling can be reused.
- **Frontend.** The comment UI (the workflow developer) is not part of this change.
