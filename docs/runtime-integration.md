# Runtime Integration

This configuration supports EA-21, under EA-1. the integration maintainer owns integration and the access maintainer coordinates review. Scope covers the authentication runtime, synthetic accounts, and reproducible configuration. The integration owner continues environment maintenance, acceptance, and result recording. See the 2026-10-09 verification record for executed checks and remaining work.

## Scope

This configuration runs frontend, API, and PostgreSQL in one local Compose project, reusing existing backend images, migrations, and account tooling. Vite proxies `/api` to the real API, using normal login mode `VITE_DESIGN_REVIEW=0`.

| File | Purpose |
| --- | --- |
| `deploy/.env.example` | Example local database password and ports; actual values belong in ignored `deploy/.env` |
| `deploy/compose.integration.yaml` | Adds the frontend service and allowed browser Origin to existing Compose |
| `scripts/runtime.sh` | Uses the `donut-integration` project consistently for startup, accounts, and shutdown |
| `.gitlab-ci.yml` | Retains existing frontend/backend checks and adds GitLab JUnit reports |

Local services bind only to `127.0.0.1`; database and dependency volumes are separate from `donut-development`. Use one `donut-integration` instance per machine; stop projects sharing its ports or change local ports first. Shared Demo HTTPS, access, and controlled deployment require separate configuration and verification.

## Start

Start Docker Desktop and confirm Docker Compose is available. Run these commands from the repository root; Windows users can use Git Bash. Starting the environment alone requires no host Node, pnpm, or Python installation.

```bash
git branch --show-current
bash scripts/runtime.sh init
bash scripts/runtime.sh config
bash scripts/runtime.sh up
bash scripts/runtime.sh status
```

The commands run from a release checkout or extracted source archive. For the course assessment, follow the installation manual. The 9 October verification record below describes the earlier integration branch. `init` creates `deploy/.env` only if absent and preserves existing configuration. `config` validates configuration; only `up` builds the API, migrates this local database, and starts services. Initial image downloads and dependency installation need network access; wait for frontend installation before opening the page.

Default entry points:

| Service | Address / expected result |
| --- | --- |
| Frontend | `http://127.0.0.1:5173`, showing login |
| API readiness | `http://127.0.0.1:8000/health/ready`, returning 200 when database and migrations are ready |
| API documentation | `http://127.0.0.1:8000/docs` |
| PostgreSQL | Host `127.0.0.1:55432`; containers use `db:5432` |

If ports are occupied, change `DONUT_DB_PORT`, `DONUT_API_PORT`, or `DONUT_WEB_PORT` in `deploy/.env`, then run `up`. Allowed browser Origins follow the API/frontend ports; the API address between containers remains `http://api:8000`.

## Synthetic Accounts

Create two Operations accounts in the same team and a separate account administrator. Each command prompts for and confirms a 12–1024-character password without echoing it. Use synthetic details and keep passwords out of commands, Git, screenshots, and logs.

```bash
bash scripts/runtime.sh account --username ops-a --display-name "Demo Ops A" --team demo-operations --capability operations
bash scripts/runtime.sh account --username ops-b --display-name "Demo Ops B" --team demo-operations --capability operations
bash scripts/runtime.sh account --username admin-a --display-name "Demo Admin A" --capability account_admin
```

The tool refuses to modify an existing account; continue using that account. Account administration does not automatically include Operations capability. To test last-administrator protection later, create `admin-b` with the same command; that acceptance belongs to the account task.

## Test Entry Points

These entry points allow the integration owner and module contributors to reproduce checks. Record the commit and environment for each result; historical verification does not establish acceptance for later commits or shared Demo.

### Frontend

After the frontend service starts, run:

```bash
bash scripts/runtime.sh compose exec -T frontend pnpm typecheck
bash scripts/runtime.sh compose exec -T frontend pnpm test:ci
bash scripts/runtime.sh compose exec -T frontend pnpm build
```

`test:ci` runs the same existing test files as `pnpm test`, printing results and writing `frontend/test-results.xml`. It uses Node's built-in reporter without new test dependencies; `pnpm test` remains available. Complete browser flows require separate acceptance.

### Backend

Install Python 3.12/3.13 and uv on the host, then run in `backend/`:

```bash
uv sync --locked
uv run ruff format --check .
uv run ruff check .
uv run pyright
TEST_DATABASE_URL=postgresql+psycopg://donut:local-development-only@127.0.0.1:55432/donut uv run pytest --junitxml=test-results.xml
```

The database URL above matches the default local configuration. If the password or database port changes, update the local command without committing the actual connection string. Existing pytest fixtures create a separate schema per run, migrate it, and clean up their own schema. Without `TEST_DATABASE_URL`, tests use SQLite, which does not establish PostgreSQL concurrency behavior.

### GitLab CI

After committing and opening an MR, existing rules automatically run `backend-checks` and `frontend-checks`; merging into `main` also runs them. Merely pushing an ordinary feature branch may not create a pipeline.

Both jobs upload JUnit reports retained for one week, attempting to upload available reports even after test failures. Open MR or Pipeline **Tests** for failed cases and job logs for dependency, type, or build failures. A job that fails before testing may have no XML; resolve its first logged error. Displaying a report does not turn a failed job into a pass.

## Handoff Checklist

- [ ] Start the environment on your own machine and record commit, service ports, and readiness.
- [ ] Create two same-team Operations accounts and a separate administrator; verify that passwords are absent from delivery records.
- [ ] Check login, logout, same-team access, and error paths against parent task S01 AC1–AC6; add missing tests.
- [ ] Run existing frontend/backend tests, PostgreSQL checks, and browser integration; record passed / failed / skipped.
- [ ] Resolve integration failures with module owners, providing reproduction steps and relevant request_id values.
- [ ] Obtain passing CI on the final commit and another member's review; state verified scope and remaining acceptance in the MR.

The `main` baseline merged into this branch (`b84c05c0`) mounts authentication, Case, and `/api/accounts` routes. See [Account administration API](accounts-api.md) for queries, deactivation/reactivation, and session revocation. In this verification run, an administrator received 200 from `/api/accounts`, while an Operations-only account received 403. Account administration does not automatically grant Case access.

The workspace and details still contain demo data at this recorded baseline; preview pages do not substitute for real-data acceptance. Real list/detail integration belongs to EA-24 and must be followed by a complete browser check of two same-team Operations accounts accessing the same real Case. Account-administration browser actions and shared Demo deployment also need separate acceptance.

## Troubleshooting

| Symptom | Next action |
| --- | --- |
| Docker cannot connect | Start Docker Desktop, run `docker info`, and confirm current-user access |
| Port occupied | Change the corresponding port in `deploy/.env`, then run `up` |
| API readiness 503 | Run `bash scripts/runtime.sh compose logs --tail 80 db api`; inspect database and migrations; redact connection strings and other sensitive values before sharing logs |
| Page temporarily unavailable | Check `bash scripts/runtime.sh compose logs --tail 80 frontend` for completed dependency installation; resolve network or lockfile errors first |
| Login returns `ORIGIN_DENIED` | Compare the actual browser address with allowed Origins; run `up` to apply changed ports |
| Account or database password mismatch | Account tooling does not reset passwords; changing `.env` does not change passwords in existing database volumes. Preserve data and contact the environment owner |
| `GET /api/accounts` returns 404 | This baseline mounts the route; check running commit, Vite proxy target, and request path, then rebuild the API with `up` after backend updates. For an individual account's 404, also check that the account exists |
| Account API returns 401 / 403 | For 401, log in again; for 403, confirm `account_admin`. Operations alone cannot administer accounts |

View status and stop the environment:

```bash
bash scripts/runtime.sh status
bash scripts/runtime.sh down
```

`down` preserves database and dependency volumes for subsequent `up`. After backend source changes, run `up` to rebuild; Vite updates mounted frontend source.

## Review Status

This branch provides local configuration and handoff entry points in MR !16. the integration maintainer is Assignee and the access maintainer is Reviewer. Startup, test, and browser login/logout results are recorded in the verification record against the tested commit.

Configuration-MR merge and completion of EA-21 or parent EA-1 are separate decisions. Shared environment, real workspace/details, and parent-task browser acceptance remain outstanding. Check latest CI and remaining work after each update before requesting review.

## References

- [Docker Compose merge rules](https://docs.docker.com/compose/how-tos/multiple-compose-files/merge/)
- [Node.js 22 test reporters](https://nodejs.org/download/release/latest-jod/docs/api/test.html#test-reporters)
- [GitLab unit test reports](https://docs.gitlab.com/ci/testing/unit_test_reports/)
- [Authentication contract](auth-api.md)
- [Backend guide](backend-guide.md)
