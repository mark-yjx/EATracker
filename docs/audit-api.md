# EA-28 — Audit Events and Business Transactions

This Story 4 subtask is owned by the access maintainer. Case creation, version updates, external outcomes, blockers, and the EA-32 account status API record audit events in the same transaction through this module. Integration tests cover the real Case and account APIs, rollback on failure, and the restricted runtime identity. Integration of the full browser history page and shared environment continues under the relevant tasks.

## Event contract

`append_event(db, principal, clock, ...)` accepts records and before/after values loaded by the business service and returns `AuditEventOut`:

| Field | Source and meaning |
| --- | --- |
| `id` | Server-generated UUID. |
| `entity_kind` / `entity_id` | `case` or `account`; the target ID loaded by the business service. A Case ID may be converted to a string. |
| `event_type` | Server-selected, dot-separated type, such as `case.updated` or `account.disabled`. |
| `actor_user_id` | Principal returned by the authentication dependency, using the real account UUID. |
| `operations_team_id` | Team UUID loaded from the Case; empty for account management events. |
| `occurred_at` | UTC time from the server Clock. |
| `before_values` / `after_values` | Business-field snapshots; Decimal values are preserved precisely as strings. |
| `reason` | Reason required for account status operations and hours/rate/amount changes. |

Snapshot fields use a server-side allowlist. Do not pass raw requests, passwords, password hashes, cookies, tokens, CSRF values, or client-specified actors. Use Decimal for amounts and rates to avoid floating-point money. Business services must map their own field names to the contract; assess data sensitivity and retention scope before adding fields.

The allowed `blocker_description` field stores the text at creation, modification, and resolution. Modification events record the old and new values; the history API returns actual changes in `changes.blocker_description`. If the description also changes during resolution, both changes are recorded together. History reads do not depend on the current blocker text, which may be overwritten. Old events without description snapshots from before the fix are not backfilled or rewritten.

## Integrating business updates

Use the same database Session returned by the authentication dependency. The business service first validates permissions, input, state transitions, and expected_version, then updates the record and appends an event, and finally commits a single transaction.

```python
from app.modules.audit.service import append_event

# The business service has loaded and locked the case or performed an atomic version check;
# principal comes from the authentication dependency. Before and after are server-read values.
append_event(
    db,
    principal,
    clock,
    entity_kind="case",
    entity_id=str(case.id),
    event_type="case.updated",
    operations_team_id=case.operations_team_id,
    before_values=before,
    after_values=after,
    reason=reason,
)
db.commit()
```

The audit module only flushes; it does not begin or commit a transaction or create a second Session. On any business or audit failure, the caller must roll back and return an error; it must not catch an audit exception and commit the business change. Reject version conflicts and invalid updates before appending a success event. [SQLAlchemy transactions and flush](https://docs.sqlalchemy.org/en/20/orm/session_basics.html#flushing)

`list_events(...)` returns history ordered by server time and event ID, with a limit of 1–200. The Case route first loads and authorizes the real Case, then passes its trusted team ID. Operations users in the same team can read it; an account with only account_admin cannot thereby read Case history. Account management history is restricted to account_admin. The module has no general HTTP endpoint for writing, changing, or deleting audit events.

## Database protection and deployment

Migration `0002_audit_events` follows the authentication migration and preserves existing accounts and sessions. The audit table references actors and teams, so physical deletion of referenced records is rejected; account deactivation preserves history. PostgreSQL triggers reject UPDATE, DELETE, and TRUNCATE; SQLite triggers reject UPDATE and DELETE. Corrections to business data produce new events.

Separate migration and runtime identities in shared environments. The migration/owner identity creates the table; the existing runtime role receives only SELECT and INSERT on the audit table. Grant access using `backend/sql/audit-writer-grants.sql`, then call `verify_history_writer(connection)` through the real application connection. It rejects owners and owner members, superusers and their members, CREATEROLE, and table- or column-level UPDATE, DELETE, TRUNCATE, or TRIGGER privileges. Retain the runtime role's necessary privileges on other business tables. [PostgreSQL privileges](https://www.postgresql.org/docs/17/sql-grant.html)

Local development Compose uses a bootstrap database account and does not prove that shared runtime role permissions are configured. On startup, the production application checks identity and audit permissions through its real engine connection. It refuses to start if the check fails and does not grant permissions automatically. Development and test may still use a temporary database owner for migrations and tests.

After migrations, business-table grants, and `audit-writer-grants.sql` are complete, the environment owner should inject the actual runtime connection into `DONUT_DATABASE_URL` and run:

```bash
uv run python -m app.preflight_permissions --scope audit
```

The command only reads the catalog, uses a READ ONLY transaction, and rolls back at the end; it does not change privileges, data, or roles. `--scope audit` diagnoses audit permissions only; omitting the scope checks both audit and calculation modules. JSON output includes the database, current role, login role, schema, and each result, without printing the DSN or credentials. Exit code 0 means success, 1 means a role, table, or privilege does not meet the requirements, and 2 means a configuration or connection check error. Connect directly as the actual runtime LOGIN; logging in as owner and using `SET ROLE` does not pass. The environment owner must still configure and run this check against the actual shared role; a local pass does not prove shared deployment. For calculation permissions, see [Above EA calculation API](calculations-api.md#production-database-permissions).

Triggers and restricted roles protect ordinary application writes. Database administrators can still change tables, privileges, or triggers; this does not claim to prevent a privileged administrator from rewriting all stored data. Hash chains and independent digests are outside this implementation.

## Local verification

Run Ruff, Pyright, SQLite pytest, and PostgreSQL pytest in `backend/`. Tests cover server attribution, field allowlists, reasons for key changes, same-team history access, separation of account administration and Case permissions, history immutability, rollback on business or audit failure, append access and rejected modifications under a real restricted role, column-level grants, TRUNCATE rejection, and authentication/CSRF integration probes.

Each test run uses a separate database file or temporary PostgreSQL schema, avoiding deletion of history to reset test data. Regression coverage includes real Case version conflicts, updates, blocker snapshots, and the history API. Production-permission tests create a random temporary LOGIN, run the full application after an actual login and verify business writes, then clean up the test role and schema. API probes test underlying dependencies and are not evidence of real Case integration.
