# Case handover and current next action API

**Owner: the case maintainer · Task: EA-48 (!57) · Parent: EA-11 · Coordinates with EA-14, EA-46 (!55), EA-44, EA-10 (!54)**

Source: the client's 19 October UX/CX feedback, point 6: "for cases requiring intervention, clearly show what needs to happen next, who is responsible, and whether there is a due date or pay-cycle impact". The design follows the access maintainer's confirmed v1 note on !57 (20 Oct).

This document is the handoff for the interface developer (workspace and Case page) and the access maintainer (reconciliation). It builds on [cases-api.md](cases-api.md): same sessions, CSRF, team scope, error format and transactions. All sample data is synthetic.

The 21 October client-feedback guide adds the complete page controls and a separate, sourced team payroll calendar. Payroll early warnings do not change the current-action due-date rules below.

## 1. Decisions (v1, team-confirmed; not client-confirmed)

| Topic | Decision |
| --- | --- |
| Who can hand a case over | An account with the explicit **`case_supervisor`** capability **and** `operations` in the case's team. `account_admin` and `ea_rule_admin` grant nothing here |
| Who can receive a case | An **active** account with `operations` in the **same team**, other than the current owner. A supervisor may take a case themselves |
| Next action | **One stored current action per case**, written by Operations. Not derived from stage or fields |
| Who maintains it | Any Operations colleague in the case's team |
| Who is responsible | The **current case owner**. A handover moves responsibility for the current action; completed actions keep the owner at completion |
| Deadline | Optional, **date-only**, entered by Operations **with its source** (both or neither). Nothing is inferred from `expected_pay_cycle` or stage |
| Due state | Compares the deadline with **today in `Australia/Sydney`**. No early-warning threshold |
| Completing | Ends the due indication and keeps the action in history. It never changes stage, amounts, findings, blockers or follow-up status |

## 2. Endpoints

| Method | Path | Change |
| --- | --- | --- |
| GET | `/api/cases/transfer-recipients` | Supervisor-only picker: active same-team Operations colleagues |
| POST | `/api/cases/{case_id}/transfer` | **New.** Hand a case over |
| GET | `/api/cases/{case_id}/actions` | **New.** Current action first, then completed ones, newest first |
| POST | `/api/cases/{case_id}/actions` | **New.** Record the current action |
| PATCH | `/api/cases/{case_id}/actions/{action_id}` | **New.** Edit the current action |
| POST | `/api/cases/{case_id}/actions/{action_id}/complete` | **New.** Complete the current action |
| GET | `/api/cases`, `/api/cases/{case_id}` | Every case now includes `current_action` |
| GET | `/api/cases/{case_id}/history` | New event types `case.owner_transferred`, `case.action_recorded`, `case.action_updated`, `case.action_completed` |

Every response that contains a case (create, list, detail, update, transfer, blocker and calculation version conflicts) carries `current_action`. Writes need the usual allowed origin and `X-CSRF-Token`.

## 3. Supervisor capability

- Migration `0013_case_supervisor_capability` (after `0012_merge_imports_ea`) adds `case_supervisor` to the `user_capabilities` check constraint. **No existing account is given it.** Downgrade is refused while any account still holds it.
- `GET /api/me` lists it in `capabilities`; show the transfer control only when both `operations` and `case_supervisor` are present. The server re-checks on every request, so a removed capability takes effect on the next request.
- Granting (development and Demo only, run by the maintainer):

  ```bash
  cd backend
  uv run python -m app.modules.accounts.grant --username <existing account> --capability case_supervisor
  ```

  It takes the account-change lock, is idempotent, never removes anything, and refuses an unknown account, an unknown capability, or `operations` for an account without a team. `provision` also accepts `case_supervisor` for new accounts.

## 4. Hand a case over

```http
POST /api/cases/41/transfer
X-CSRF-Token: <value of the CSRF cookie>
Content-Type: application/json

{
  "expected_version": 3,
  "new_owner_user_id": "40de3203-72e3-4369-b6d3-e34dbb4bdeb5",
  "reason": "Covering while the owner is on leave"
}
```

`200 OK` returns the case with the new owner, the version increased by one, and `current_action.responsible_*` now naming the new owner.

- `expected_version` is the version the screen last loaded; anyone still holding the old version gets `409 CASE_VERSION_CONFLICT` on their next write.
- `reason` is required, 1 to 1000 characters after trimming.
- Only the owner changes. Stage, blockers, fields, calculations and actions stay as they are, and every colleague in the team keeps seeing the case.
- The recipient's account row is locked first, then the case. An account deactivation either finishes first (and the transfer is rejected with 422) or waits until the transfer commits. The owner change and its history event are saved in one transaction.

| Status | `code` | When |
| --- | --- | --- |
| 401 | `UNAUTHENTICATED` | Not signed in |
| 403 | `FORBIDDEN` | No `operations` access, or no `case_supervisor`. The owner and ordinary colleagues get this too |
| 403 | `ORIGIN_DENIED`, `CSRF_FAILED` | Write without the allowed origin or CSRF proof |
| 404 | `NOT_FOUND` | The case does not exist or belongs to another team |
| 409 | `CASE_VERSION_CONFLICT` | `expected_version` is out of date; `error.current` is the latest case |
| 400 | `NO_CHANGES` | The case already belongs to that colleague |
| 422 | `VALIDATION_ERROR` | `body.new_owner_user_id`: "Choose an active Operations colleague in your team." (inactive, no Operations access, another team or unknown: one message for all). `body.reason`: missing or blank. Unknown fields are rejected |

History event `case.owner_transferred`: `changes.owner_user_id` old/new, `reason`, and `details.previous_owner_display_name` / `details.new_owner_display_name`. The actor is the supervisor from the server session; the time is the server's.

## 5. Current action

### Record

```http
POST /api/cases/41/actions
Content-Type: application/json

{
  "expected_version": 1,
  "description": "Ask Salaries to confirm the reversal",
  "deadline": "2026-10-09",
  "deadline_source": "Payroll calendar, Oct 2026"
}
```

`201 Created`:

```json
{
  "id": 1,
  "case_id": 41,
  "description": "Ask Salaries to confirm the reversal",
  "deadline": "2026-10-09",
  "deadline_source": "Payroll calendar, Oct 2026",
  "status": "active",
  "due_state": "due",
  "due_evaluation": {
    "evaluated_on": "2026-10-07",
    "timezone": "Australia/Sydney",
    "rule_version": "due-v1"
  },
  "responsible_user_id": "87b4efad-e61c-4e49-acee-8b4ec138d69f",
  "responsible_display_name": "ops-a",
  "responsible_active": true,
  "created_by_user_id": "87b4efad-e61c-4e49-acee-8b4ec138d69f",
  "created_at": "2026-10-07T00:00:00Z",
  "updated_by_user_id": "87b4efad-e61c-4e49-acee-8b4ec138d69f",
  "updated_at": "2026-10-07T00:00:00Z",
  "completed_by_user_id": null,
  "completed_at": null,
  "completion_note": null,
  "case_version": 2
}
```

- `description`: required, 1 to 500 characters after trimming.
- `deadline` (`YYYY-MM-DD`) and `deadline_source` (up to 500 characters) go together: both or neither. A blank source counts as none.
- `expected_version` is optional on all action writes. When sent and out of date: `409 CASE_VERSION_CONFLICT` with the latest case. Every action write increases the case version by one.
- Only one action can be current. Recording another gives `409 ACTION_ALREADY_ACTIVE` with the current one in `error.current`, so a retried request after a lost response is safe: the screen shows the action that was saved. On PostgreSQL a partial unique index backs this up for concurrent requests.

### Edit

`PATCH /api/cases/41/actions/1` with any of `description`, `deadline`, `deadline_source` (and optional `expected_version`). Send only what changes; `null` clears the deadline (clear the source with it). `200 OK` returns the action.

### Complete

`POST /api/cases/41/actions/1/complete` with optional `note` (up to 1000 characters) and `expected_version`. `200 OK` returns the action with `status: "completed"`, `completed_by_user_id`, `completed_at`, `completion_note`, `due_state: null` and `due_evaluation: null`. The case's `current_action` becomes `null`; a new action can then be recorded.

### List

`GET /api/cases/41/actions` returns the current action (if any) first, then completed ones, newest first. `[]` when the case has never had one.

### Errors

| Status | `code` | When |
| --- | --- | --- |
| 401 / 403 | `UNAUTHENTICATED`, `FORBIDDEN`, `ORIGIN_DENIED`, `CSRF_FAILED` | As for other case writes; no Operations access is `403` |
| 404 | `NOT_FOUND` | Case not in your team, or the action does not belong to this case |
| 409 | `CASE_VERSION_CONFLICT` | `expected_version` out of date; `error.current` is the latest case |
| 409 | `ACTION_ALREADY_ACTIVE` | Recording while one is current; `error.current` is that action |
| 409 | `ACTION_COMPLETED` | Editing a completed action. Record a new one instead |
| 409 | `ACTION_ALREADY_COMPLETED` | Completing twice |
| 400 | `NO_CHANGES` | An edit that changes nothing |
| 422 | `VALIDATION_ERROR` | `body.description` missing, blank or too long; `body.deadline_source`: "Say where this deadline comes from."; `body.deadline`: "Enter the deadline this source refers to."; unknown fields |

## 6. `current_action` on every case

`null` when the case has no current action, otherwise the action object above. For the Case page and workspace:

| `due_state` | Meaning (deadline vs. `due_evaluation.evaluated_on`) | Suggested display |
| --- | --- | --- |
| `no_deadline` | No deadline entered | "No deadline" (neutral, not a problem) |
| `due` | Deadline is later than today | "Due 9 Oct 2026" with the source |
| `due_today` | Deadline is today | "Due today" |
| `overdue` | Deadline has passed | "Overdue since 9 Oct 2026" |
| `null` | Completed action (only in the action list) | No due indication |

- `evaluated_on` is today in Sydney at the moment the server answered. Example: 12:59:59 UTC on 7 October is still 7 October in Sydney (UTC+11), and 13:00:00 UTC is already 8 October. Daylight saving changes come from the timezone database.
- `rule_version` (`due-v1`) changes if the rule ever changes, so a screen or export can say which rule it showed.
- The due state is computed on every read and never stored, so it moves with the clock without a background job.
- `responsible_active: false` means the owner's account is disabled: show that the case needs a handover. Nothing is reassigned automatically.
- `overdue` only means the entered deadline has passed. Whether a payment was actually made is reconciliation's job (EA-10 / !54).

## 7. History

Action writes appear in `GET /api/cases/{case_id}/history` like other case changes, with actor, server time and case version:

```json
{
  "event_type": "case.action_updated",
  "actor_user_id": "b1cba26f-4410-4ce5-900d-2c7bd004a9f7",
  "actor_display_name": "ops-b",
  "occurred_at": "2026-10-07T00:00:00Z",
  "case_version": 3,
  "changes": {
    "action_deadline": {"old": "2026-10-09", "new": null},
    "action_deadline_source": {"old": "Payroll calendar, Oct 2026", "new": null}
  },
  "reason": null,
  "details": {
    "action_id": 1,
    "responsible_user_id": "87b4efad-e61c-4e49-acee-8b4ec138d69f"
  }
}
```

- `case.action_recorded` shows the new description, deadline and source; `case.action_completed` has empty `changes` and the completion note as `reason`.
- `details.responsible_user_id` is the owner **at the time of that event**. A later handover adds its own event and never rewrites earlier ones.

## 8. Migrations

| Revision | After | Change |
| --- | --- | --- |
| `0013_case_supervisor_capability` | `0012_merge_imports_ea` | Capability constraint; no grants |
| `0014_case_actions` | `0013_case_supervisor_capability` | `case_actions` table, check constraints (status, deadline with source, completion fields), partial unique index `uq_case_actions_one_active` (PostgreSQL and SQLite) |

Single head `0014_case_actions`. Existing cases start with `current_action: null`. If !54 lands first with its own revision, this branch adds a merge revision before handoff.

## 9. Integration notes

- **the interface developer (!55, Case page):** the workspace list returns `current_action` for every row from one extra query per page. The transfer control needs `case_supervisor` and `operations` from `GET /api/me`. For the recipient picker, list the team's active Operations accounts and let the server re-check eligibility.
- **the access maintainer (EA-44):** completing an action never touches reconciliation fields; reconciliation statuses stay separate from `due_state`.
- **the integration maintainer (!50):** browser evidence should cover a handover by a supervisor, a rejected handover by an ordinary colleague, and one action in each due state.

## 10. Verification

- `backend/tests/test_case_handover.py`: capability, eligible recipients, reason, stale version, rollback, capability removal, team isolation, history attribution; on PostgreSQL two concurrent transfers (one wins, one 409) and a deactivation that waits for an in-flight transfer.
- `backend/tests/test_case_supervisor_capability.py`: grant command and migration (no grants; downgrade refused while held).
- `backend/tests/test_case_actions.py`: record, edit, complete, one current action and safe retry, deadline/source pairing, every due state, Sydney midnight and daylight saving, transfer moving responsibility but not history, permission revocation, team isolation, rollback; on PostgreSQL concurrent recording and concurrent edit/complete.
- `backend/tests/test_case_actions_migration.py`: upgrade with existing cases and the one-active index.

## 11. Open questions

| Question | Current answer | Who |
| --- | --- | --- |
| Who holds `case_supervisor` on the Demo? | Granted explicitly by the maintainer; currently the interface developer | Team |
| Should "at risk" warn before the deadline? | No threshold in v1 | Client |
| Where do deadlines come from? | Entered per action with a source; no pay-cycle calendar | Client |


### Concurrent account locks

The transfer route acquires the same transaction guard as account-status changes,
before authentication locks the actor/session. It then locks the recipient and Case.
This serialises multi-account writes, including reciprocal Supervisor transfers and
deactivation, without relaxing current-account checks. Ordinary Case operations do
not acquire this guard. Commit or rollback releases it, including on denied requests.
