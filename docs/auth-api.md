# EA-19 — Authentication API and integration

The implementation covers the backend portion of S01. Real Case routes and account controls now use the shared authentication runtime; tests exercise their real APIs in addition to dependency probes. S01 completion still requires the combined browser journey and shared-runtime acceptance by the relevant frontend/runtime tasks.

## API

| Method | Path | Request | Result |
| --- | --- | --- | --- |
| POST | `/api/auth/login` | JSON `username`, `password`; allowed `Origin` | 200 Identity and two cookies |
| GET | `/api/me` | Session cookie | 200 Identity |
| POST | `/api/auth/logout` | Session cookie, allowed `Origin`, `X-CSRF-Token` | 204; revoke current session and clear cookies |
| GET | `/health/live` | None | 200 process alive |
| GET | `/health/ready` | None | 200 only when the database and migration are ready; otherwise 503 |

Identity example (identifiers below are illustrative):

```json
{
  "user": {
    "id": "00000000-0000-4000-8000-000000000001",
    "username": "ops-a",
    "display_name": "Demo Ops A",
    "active": true
  },
  "operations_team_id": "00000000-0000-4000-8000-000000000002",
  "capabilities": ["operations"]
}
```

The server supplies identity, team and capabilities from current account records. Unknown login fields are rejected. `account_admin` does not imply `operations`. Operations access is scoped to the account's team; Case owner is responsibility metadata and must not filter colleague visibility.

## Sprint 2 capability contract

Sprint 2 retains the existing independent `operations` and `account_admin`
capabilities. A combined account has both capabilities; it is not a new role or
a superuser. Authorization is enforced on each API request using current account
state, not a role cached at login or the visibility of a frontend control.

The table describes implemented APIs. "Allowed" still requires valid input and
any applicable version, author, Origin, CSRF and last-active-administrator checks.
Operations access also requires a configured Operations team.

| Action | Ops only | Account admin only | Combined account | Unauthenticated / disabled account's old session |
| --- | --- | --- | --- | --- |
| Read own identity; sign out current session | Allowed | Allowed | Allowed | 401 |
| List, read, create and update Cases; read Case history; manage blockers | Own team's Cases | 403 | Own team's Cases | 401 |
| Read/add comments, view versions and give/remove own reactions | Own team's Cases | 403 | Own team's Cases | 401 |
| Correct, withdraw or replace a comment | Own comment, within own team | 403 | Own comment, within own team | 401 |
| Read calculation rules; calculate or read a Case's calculation history | Rules readable; Cases scoped to own team | 403 | Rules readable; Cases scoped to own team | 401 |
| List/read accounts, enable/disable accounts and read account history | 403 | Allowed | Allowed | 401 |
| CSV import preview and confirmation | Pending import contract | No Ops permission implied | Pending import contract | No access intended; endpoints not yet implemented |

- Account administration is currently application-wide, not scoped to the
  administrator's Operations team. It does not grant access to other teams'
  Cases or permission to edit another author's comments.
- Foreign-team Case lookups and mutations return 404, including nested history,
  comments and calculations. Lists and counts contain only the current team's
  Cases. The server does not use owner ID as a visibility boundary.
- An active account can remain authenticated after a capability is removed.
  Existing independent sessions immediately observe the remaining capabilities
  on their next request; missing capabilities result in 403. Disabling an account
  instead revokes every session and results in 401. Re-enabling requires a fresh
  login and never restores an old session.
- Account creation, password changes, capability assignment, team-level
  administrators and rate maintenance have no new HTTP interface in this slice.
  Controlled capability maintenance must follow the account-change guard and
  account-lock order in [accounts-api.md](accounts-api.md).
- Import authorization is a handoff to Sprint 2 / 05 and 06: the proposed slice
  uses Operations capability and team scope. Confirm the CSV contract and scope
  with the team/PO before implementing those endpoints. A combined account does
  not bypass their checks. This table does not claim import acceptance.

Errors have `error.code`, `error.message`, optional safe `error.fields`, and `request_id`. Responses include `X-Request-ID` and `Cache-Control: no-store`.

| Status / code | Frontend behaviour |
| --- | --- |
| 401 `INVALID_CREDENTIALS` | Show the generic sign-in error; no new session is created |
| 401 `UNAUTHENTICATED` | Show sign-in; keep the unsaved Case draft locally |
| 403 `FORBIDDEN` | Explain missing capability; do not repeat the protected operation |
| 403 `ORIGIN_DENIED` | Check the same-origin proxy and configured allowed origins |
| 403 `CSRF_FAILED` | Refresh the session's CSRF proof before retrying |
| 404 `NOT_FOUND` | Do not reveal foreign-team Case existence |
| 422 `VALIDATION_ERROR` | Map safe field messages to the form |
| 503 `SERVICE_UNAVAILABLE` / `NOT_READY` | Offer retry; credentials and database internals are excluded |

## Browser contract

- Prefer the same origin with relative `/api` URLs. Development origins default to `http://localhost:8000` and `http://127.0.0.1:8000`. A separate frontend dev server should proxy `/api` and explicitly add its origin to `DONUT_ALLOWED_ORIGINS`. Wildcard CORS is not enabled.
- Local development cookies: `donut-dev-session` (HttpOnly) and `donut-dev-csrf` (readable). With `DONUT_ENVIRONMENT=production`, names become `__Host-donut-session` / `__Host-donut-csrf`, both Secure, Path=/, SameSite=Lax, with no Domain. Production origins must use HTTPS.
- JavaScript reads only the CSRF cookie. On logout and future protected writes, send its value in `X-CSRF-Token`. The proof is bound to the current server session; an allowed Origin is also required. Browser fetch supplies Origin automatically for POST. CLI requests must supply it explicitly.
- Session idle expiry is 30 minutes and absolute expiry is 8 hours. Reads and automatic polling do not extend idle expiry. A `/api/me` call caused by deliberate user interaction may send `X-User-Activity: 1`; background polling must omit it. Authenticated writes also count as activity when committed.
- Every login creates an independent session. Logout revokes only the current session. Tabs sharing that cookie sign out together; other independent sessions survive.
- Passwords use Argon2id. PostgreSQL stores only session/CSRF digests. Do not log request bodies, Cookie headers or CSRF proofs in the frontend, proxy or application.

Same-origin logout:

```javascript
const csrfName = location.protocol === "https:" ? "__Host-donut-csrf" : "donut-dev-csrf";
const csrf = document.cookie.split("; ").find(item => item.startsWith(csrfName + "="))?.split("=")[1];
const response = await fetch("/api/auth/logout", {
  method: "POST",
  credentials: "same-origin",
  headers: { "X-CSRF-Token": csrf ?? "" }
});
```

Cookie names are tied to backend environment, so use the environment's configured name if developing through a local HTTPS proxy.

## Backend integration boundaries

- `Principal` is immutable and contains only user ID, team ID and capabilities.
- Case routes depend on `get_operations_principal` and the shared `get_db`; all list/count/detail queries are scoped by `principal.operations_team_id`. For a fetched Case, `require_case_team` returns 404 for foreign teams. Never use a client-supplied role, team or actor.
- All authenticated requests acquire the account lock before the session lock. Future account status and capability changes must follow the same account-first ordering. Protected mutations retain those locks until their business transaction commits; the deactivation race is covered on PostgreSQL.
- Routes/services commit before returning success. The request dependency rolls back any remaining transaction and closes the Session; stores never commit independently. Authentication can already have opened a transaction, so do not begin another unconditionally.
- S06 account controls revoke every target session in the same locked status/audit transaction, protect the last active administrator and require fresh login after re-enable. See [accounts-api.md](accounts-api.md) for endpoints, guard ordering, setup and recovery.
- Production startup checks the actual PostgreSQL runtime login and rejects unsafe audit or calculation-history privileges. Provision migrations using a separate owner identity, apply the audit and calculation grant scripts, then run the combined preflight described in the [calculation deployment notes](calculations-api.md#production-database-permissions). A development bootstrap/owner login cannot run the production application.
- Auth uses narrow account/session contracts. JWT or SSO adapters can be introduced later while preserving Principal, current account checks, expiry and revocation.

## Local checks

Use Python 3.12 or 3.13. From `backend/`:

```bash
uv sync --locked
uv run ruff format --check .
uv run ruff check .
uv run pyright
uv run pytest
TEST_DATABASE_URL=postgresql+psycopg://donut:local-development-only@localhost:55432/donut uv run pytest
uv run alembic upgrade head
uv run alembic check
uv run python -m app.export_openapi > /tmp/donut-openapi.json
uv run python -m scripts.smoke_auth
```

The default tests use a temporary SQLite database for portable checks; the PostgreSQL run covers the same behaviour plus real row locking. PostgreSQL tests create a unique schema for the run and remove only that schema afterward. The smoke command targets localhost only, creates a unique synthetic account, verifies the live HTTP flow, and removes only its own records. No existing accounts or application data are reset.

### Sprint 2 regression coverage

The regressions sign in through the real API with independent cookie jars and
use the real application routes and database. They do not bypass authentication
with dependency overrides. Two tabs sharing one browser cookie are not independent
sessions; browser verification should use separate contexts or profiles.

| Contract | Regression evidence |
| --- | --- |
| Logout affects only the current independent session | `test_auth.py::test_independent_sessions_survive_other_session_logout`; `test_cases_sessions.py::test_two_sessions_of_one_user_work_independently` |
| Both capabilities work together without team/author overrides | `test_combined_capabilities.py::test_combined_account_has_both_capabilities_without_team_or_author_override` |
| Removing either capability affects both live sessions without removing or granting the other | Both parameter cases of `test_combined_capabilities.py::test_removing_one_capability_updates_independent_sessions_without_granting_the_other` |
| Disable/re-enable never restores old sessions; colleagues retain Case, comment/reaction and calculation history | `test_sprint1_integration.py::test_account_api_revokes_all_real_case_routes_and_retains_owner_history` |
| Revocation also applies to account administration | `test_sprint1_integration.py::test_current_admin_revocation_applies_to_every_account_endpoint` |
| Ops-only, admin-only, unauthenticated and foreign-team requests | Existing `test_accounts.py`, `test_cases_sessions.py`, `test_comments.py` and `test_calculations_api.py` API regressions |
| Deactivation races, concurrent administrators and retained history permissions | PostgreSQL-only cases in `test_auth.py`, `test_cases_sessions.py`, `test_accounts.py` and `test_runtime_permissions.py` |

For a focused run from `backend/`:

```bash
uv run pytest tests/test_auth.py tests/test_accounts.py tests/test_cases_sessions.py \
  tests/test_combined_capabilities.py tests/test_sprint1_integration.py \
  tests/test_comments.py tests/test_calculations_api.py
```

Repeat against a disposable PostgreSQL database through `TEST_DATABASE_URL` to
exercise locking. A SQLite pass with skipped PostgreSQL cases is not concurrency
evidence. The standard backend CI job runs these regressions on PostgreSQL;
record its actual outcome separately from local checks. Real browser navigation
and the integrated CSV journey remain Sprint 2 / 04, 07 and 08 acceptance work.

The GitLab job uses an ephemeral CI database and exports generated OpenAPI. Shared Tailscale deployment, frontend acceptance and actual Case access still require team integration and review. Configure ingress login rate limits before enabling a shared environment.

Design references: [FastAPI security](https://fastapi.tiangolo.com/tutorial/security/), [SQLAlchemy transactions](https://docs.sqlalchemy.org/en/20/orm/session_basics.html), [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
