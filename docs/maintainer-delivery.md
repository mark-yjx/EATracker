# Maintainer Delivery Operations

This configuration separates MR checks, daily integration tests, and shared Demo deployment. Passing MRs still require human review; automatic merging is not enabled.

## MR checks and coverage

`backend-checks` uses four independent PostgreSQL jobs. The complete test suite is distributed round-robin by sorted pytest node ID, with each test run exactly once. Each shard uploads its own JUnit, test manifest, and coverage data. `backend-coverage` waits for all four shards, checks commit consistency and that no tests are missing or duplicated, merges coverage, and exports Cobertura and OpenAPI. A failed shard or missing artifact cannot bypass aggregation checks.

Shared runners have a ten-minute job limit, including setup, tests, and artifact upload. The former two-shard configuration hit this limit after tests passed, so it was increased to four without removing tests or relaxing failure conditions. Changes to `backend-checks.parallel` must also update `backend-coverage`'s `ci_tests verify --total`; delivery configuration tests check consistency.

`frontend-checks` runs typechecks, Node unit tests, the standard build, and the design-review build, uploading JUnit and Cobertura. Coverage establishes a real baseline; no mandatory percentage threshold has been imposed without discussion.

Frontend coverage includes all business code in `src/**/*.ts` and `src/**/*.tsx`; untested UI counts as zero. Unit-test pass rates do not establish full UI acceptance.

`browser-integration` creates a disposable PostgreSQL database named `donut_e2e` on an ordinary CI runner, applies current migrations, seeds dedicated test accounts, and starts the real backend and built frontend. It checks login, Case creation, session recovery after refresh, reading the persisted Case through the API, and session invalidation after logout. Failure screenshots, traces, HTML reports, and JUnit are retained for one week.

**Acceptance boundary at the time of this record:** The Operations workspace still contains example data. Created Cases can be read through the API after refresh, but full UI restoration through list and detail routes is incomplete. This test therefore does not claim that the Case automatically appears in the UI after refresh. Full UI regression must accompany real Case integration.

Only `backend/scripts/seed_e2e.py` creates test accounts, with `DONUT_ENVIRONMENT=test` and database name `donut_e2e`. Do not import test accounts into shared Demo.

Local browser checks require a separate PostgreSQL `donut_e2e` database and must not conflict with services on ports 8000/4173:

```sh
# First set DONUT_ENVIRONMENT=test and DONUT_DATABASE_URL to a disposable donut_e2e database.
export DONUT_ALLOWED_ORIGINS='["http://127.0.0.1:4173"]'
cd backend
uv sync --locked
uv run alembic upgrade head
uv run python -m scripts.seed_e2e
cd ../frontend
pnpm install --frozen-lockfile
pnpm build
pnpm exec playwright install --with-deps chromium
pnpm test:e2e
```

## Daily integration tests

Under GitLab → Build → Pipeline schedules, `DONUT nightly integration — main (no deployment)` checks `main` daily at 03:30 Sydney time. It runs the checks above without `cd-validate-t14s` or `deploy-demo` and does not connect to the shared database. Use the schedule's Run button for an ad hoc run.

The creator owns the schedule. If that account leaves the group or its permissions change, a Maintainer should take ownership and check the next execution time.

## Shared Demo and version records

An ordinary pipeline on protected `main` automatically runs backend, frontend, delivery, and browser integration checks, then `cd-validate-t14s` to build and verify candidate images. Failed T14s verification fails the pipeline; an offline runner leaves the job waiting. MR branches and nightly schedules do not run on the T14s runner.

After successful verification, `deploy-demo` automatically deploys the same verified version and records the `demo/t14s` Environment. Deployment failure fails the pipeline. Confirm that the shared entry point and private deployment configuration are available before merging main.

GitLab → Operate → Environments shows the last actual deployment and its commit. Ordinary protected-main pipelines deploy automatically; MRs and nightly schedules do not. Record a version as deployed only after checking successful `deploy-demo` and live `/__version`; business acceptance criteria still require independent acceptance.

Use a `v*` tag and GitLab Release for Demo candidates. Release notes should identify the commit, successful pipeline, deployment record, verification scope, and known limitations. Only Maintainers may create `v*` tags.

**Known delivery limitation:** The deployment script writes current/previous records only after public health checks pass. If a public check fails after switching containers, automatic rollback may use an outdated previous record. Retrying the same revision after an interrupted build may also require cleaning an incomplete release directory. In these cases, first compare the actual running version with deployment records; the Demo owner should restore the last confirmed healthy revision. This limitation needs a separate fix. Do not describe a Demo candidate as having verified automatic rollback guarantees.

## GitLab settings and notifications

Maintainers manage project settings: no direct push to `main`, Maintainer-only merges, successful pipelines and resolved discussions required for merging, and merged results pipelines enabled. These settings live in GitLab; this repository alone does not establish their current values.

Project badges show main CI, frontend/backend coverage, and the latest release. Coverage badges obtain values only after a successful main pipeline containing the coverage configuration.

The Teams notification destination is **EA Tracker → Internal – Students**. The webhook is a secret URL stored only in GitLab integration settings; never put it in the repository, screenshots, or release notes. The workflow belongs to its creator, so ownership must be handled before that person leaves the group.
