# EA-32 — Account Deactivation, Reactivation, and Administration History

Account controls are integrated with S01's real sessions, EA-28 auditing, and the Case API in one application. They provide listing, status changes, and administration history for existing accounts. There are no HTTP interfaces for account creation, password changes, or capability assignment. Cases return their current owner's status; deactivation does not change Cases or history. Shared-environment and full browser-workspace acceptance continue under the relevant integration tasks.

## API

| Method | Path | Requirements | Response |
| --- | --- | --- | --- |
| GET | `/api/accounts?limit=100&offset=0` | `account_admin` | Accounts ordered by username / id |
| GET | `/api/accounts/{user_id}` | `account_admin` | Current account status and version |
| PATCH | `/api/accounts/{user_id}/status` | `account_admin`, valid session, Origin, CSRF | Account status after submission |
| GET | `/api/accounts/{user_id}/history?limit=100&offset=0` | `account_admin` | Retained administration events |

Read limits are 1–200 and offsets are nonnegative. Identity and CSRF cookies follow the [authentication API](auth-api.md). All responses use `Cache-Control: no-store`.

Example status-change request:

```json
{
  "active": false,
  "expected_version": 1,
  "reason": "Synthetic account no longer requires access"
}
```

To reactivate, send `active: true`, the latest read `expected_version`, and a reason. active must be a JSON boolean and expected_version a positive integer. The trimmed reason must be nonempty and at most 2000 characters. Extra fields are rejected; the server supplies actor, capabilities, and team.

Account responses contain `id`, `username`, `display_name`, `active`, `version`, `operations_team_id`, and `capabilities`, never password hashes, sessions, or CSRF information. Deactivation preserves the account and capabilities; a successful change increments version by one.

| HTTP / code | Caller handling |
| --- | --- |
| 401 `UNAUTHENTICATED` | Session missing, expired, revoked, or account inactive; return to login |
| 403 `FORBIDDEN` | Missing account_admin; do not retry the administration operation |
| 403 `ORIGIN_DENIED` / `CSRF_FAILED` | Check browser Origin and current-session CSRF against the authentication contract |
| 404 `NOT_FOUND` | The administrator's target account does not exist |
| 409 `VERSION_CONFLICT` | Read the account again and have the user confirm its current state before submitting the new version |
| 409 `ACCOUNT_STATE_UNCHANGED` | Already in the requested state; no duplicate success event is generated |
| 409 `LAST_ACTIVE_ADMIN` | Retain at least one active account configured with account_admin |
| 422 `VALIDATION_ERROR` | Invalid reason, version, boolean, or extra fields |
| 503 `SERVICE_UNAVAILABLE` | Database or audit failure; read status/version again and establish whether submission committed before retrying |

## Sessions, transactions, and concurrency

A successful change validates permission/version, checks the last administrator, saves status/version, revokes all target-account sessions, appends `account.disabled` / `account.reenabled`, and commits. Failure rolls back; neither the status change nor revocation may persist alone. Events record the server actor, UTC time, reason, and before/after active/version values.

If the connection drops after COMMIT, the client may receive failure even though the transaction succeeded. Read active/version and history before deciding to retry; do not assume every 503 means no commit.

After deactivation, old sessions receive 401 on their next protected request and login returns generic `INVALID_CREDENTIALS`. Reactivation also revokes all sessions; residual sessions do not recover and a new login is required. Administrators may deactivate themselves if another active administrator exists; on success their own session and CSRF cookies are cleared.

Status-write dependencies first acquire PostgreSQL transaction advisory lock `(1146048085, 6)`, then authenticate and lock actor/session, then lock the target account. The guard releases on commit/rollback. It serializes account-control writes, preventing two administrators from locking their own actors and then waiting on each other. Future administrator-capability writes must use the same guard; offline administration tools operating against the running system must follow the same order. [PostgreSQL advisory locks](https://www.postgresql.org/docs/17/explicit-locking.html#ADVISORY-LOCKS)

Normal authentication retains account → session lock order. When a business request races with deactivation, whichever acquires the account lock first completes its transaction. If deactivation wins, queued protected writes recheck the account/session and are rejected. SQLite is only for portable tests and uses `BEGIN IMMEDIATE` as its guard; production accepts only PostgreSQL.

## Case owner integration

`accounts.service.read_case_owner(...)` returns `id / display_name / active`. The Case service first authorizes the real Case by Operations team, then passes that record's `operations_team_id` and `owner_user_id` to display the current owner's inactive marker. IDs must come from the loaded Case, never directly from request fields. This helper is not a general account lookup endpoint.

The real Case API reads owner states in batches through `AccountReader.active_states(...)` and returns the `owner_active` boolean. Lists and details retain `owner_user_id / owner_display_name`. Cases returned by creation, update, idempotent replay, and version conflict also include this state. Deactivation neither deletes accounts, reassigns owners, nor modifies Cases. Same-team Operations colleagues retain their existing Case access. Owner transfer belongs to S07. The frontend can use `ownerLabel` for the inactive marker; real-data integration in workspace lists and detail pages remains within the relevant frontend tasks.

## Initial administrators and recovery

For local development, the owner runs the existing `python -m app.modules.accounts.provision` in a terminal, explicitly supplying `--capability account_admin` and entering a password through hidden input. The command creates only new accounts, never resets existing accounts, and is available only in development. Configure two separate active administrators; keep account credentials out of documents, logs, and Git.

After configuring the development database and applying migrations in `backend/`, run these commands separately. If an account exists, the command exits and preserves it.

```bash
uv run python -m app.modules.accounts.provision --username admin-a --display-name "Demo Admin A" --capability account_admin
uv run python -m app.modules.accounts.provision --username admin-b --display-name "Demo Admin B" --capability account_admin
```

Normal recovery uses another active administrator to reactivate the account, preserving the reason/history and requiring a new login. Operations access requires separate operations and team configuration; account_admin alone does not grant Case access.

If all administrator credentials are unavailable, the environment owner handles production recovery: pause account-control writes, use a controlled terminal and migration/maintenance identity, back up and verify existing accounts/capabilities, then restore an already-configured administrator's access using the same guard/account lock order, revoking all sessions and retaining an attributable recovery record. Do not recover by deleting audits, disabling authentication, restoring old sessions, or exposing raw credentials. Production administrator-creation/password-recovery tooling and identity-verification steps still require environment-owner confirmation. This slice adds no remotely callable recovery interface.

## Review and verification

Review guard order, expected_version, the last-administrator count, full session revocation, same-transaction audit commit, and cookie clearing after self-disable. `test_accounts.py` covers permissions/CSRF, reason/field validation, version conflicts, residual sessions, audit/commit failure rollback, and PostgreSQL concurrency. `test_sprint1_integration.py` deactivates an account through the real API and verifies that every Case endpoint, `/api/me`, logout, and account administration endpoint rejects old sessions; reactivation does not restore old cookies, and Case owner, fields, and history remain intact. `test_runtime_permissions.py` runs the production application through a real restricted PostgreSQL LOGIN, verifying that Case, account, and audit writes work together while history UPDATE/DELETE/TRUNCATE is rejected.

Run in `backend/`:

```bash
uv run ruff format --check .
uv run ruff check .
uv run pyright
uv run pytest
TEST_DATABASE_URL=postgresql+psycopg://donut:local-development-only@localhost:55432/donut uv run pytest
uv run python -m app.export_openapi > /tmp/donut-openapi.json
```

PostgreSQL tests create and clean random temporary schemas only; they do not migrate or reset existing application data. Shared environments still require a restricted runtime identity and audit-table read/append permissions under the [audit permission contract](audit-api.md).
