# DONUT Testing and CI/CD Operations Guide

For team members responsible for testing and release integration · 7 October 2026

First run the existing authentication tests locally, then use an MR to have GitLab execute the same checks. Next translate Case, workspace, calculation, and account-management acceptance criteria into tests and integrate controlled shared Demo deployment.

This guide uses the project's FastAPI, PostgreSQL, pytest, uv, Docker Compose, and university GitLab setup. Run commands sequentially, proceeding only after each succeeds. Replace YOUR-KEY with your actual Jira key.

### Deliverables

- Test plans and automation for normal flows, invalid input, permissions, concurrency, and consistency. Developers also test their own business code.
- CI configuration/results: automatic MR checks, failure logs, reports, and support for each module's checks.
- Release integration/acceptance: coordinate images, migrations, automatic deployment, and rollback with deployment administrators; record actual versions and Demo results.

### Terminology

| Term | Meaning here |
| --- | --- |
| CI | Automatic format, type, migration, and test checks after submission to an MR |
| CD | Deliver the same version to shared Demo after protected-main checks and isolated verification |
| Pipeline | One complete automated run tied to a commit |
| Job / Runner | A task / the machine or container executing it |
| MR | Merge Request into main, awaiting review and checks |
| Artifact | Job output such as OpenAPI or JUnit reports |
| Fixture | pytest preparation such as databases, users, and HTTP clients |

Read sections 2–5 for setup/tests, 6–9 for test design/acceptance, 10–13 for GitLab/MRs, and 14–16 for deployment/daily delivery.

### Contents

- [1 Project status and collaborators](#1-project-status-and-collaborators)
- [2 Prepare your environment](#2-prepare-your-environment)
- [3 Run existing tests](#3-run-existing-tests)
- [4 Verify database behavior with PostgreSQL](#4-verify-database-behavior-with-postgresql)
- [5 Start the API](#5-start-the-api)
- [6 Write your first automated test](#6-write-your-first-automated-test)
- [7 Turn six business areas into a test plan](#7-turn-six-business-areas-into-a-test-plan)
- [8 Design key business tests](#8-design-key-business-tests)
- [9 Frontend and Demo acceptance](#9-frontend-and-demo-acceptance)
- [10 Understand GitLab CI](#10-understand-gitlab-ci)
- [11 Run checks in GitLab](#11-run-checks-in-gitlab)
- [12 Submit your testing and CI MR](#12-submit-your-testing-and-ci-mr)
- [13 Investigate pipeline failures](#13-investigate-pipeline-failures)
- [14 Connect CI to shared Demo deployment](#14-connect-ci-to-shared-demo-deployment)
- [15 Daily collaboration](#15-daily-collaboration)
- [16 Project entry points and references](#16-project-entry-points-and-references)

## 1 Project status and collaborators

Historical update, 2026-10-10: main contains authentication, accounts, Cases, audits, comments, frontend, and production permission checks. Later authentication examples retain their original verification dates. Branch new tasks from current main. At this recorded point, `ci/shared-demo-cd` / MR !7 supplied T14s verification, gateway, application Compose, manual shared deployment, and compatible rollback pending review/merge. Its CD files accompany that MR. Code existence or green CI does not establish runner registration or deployment. See [T14s CD](t14s-cd.md) for enablement.

| File/directory | Use at this baseline |
| --- | --- |
| backend/pyproject.toml and uv.lock | Dependencies, Ruff/Pyright/pytest configuration, locked versions |
| backend/tests/conftest.py | Migrated test database, users, clock, client, login, csrf_headers |
| backend/tests/test_auth.py | Authentication, sessions, authorization, CSRF, migrations, transactions |
| backend/app/main.py | Real entry, health checks, authentication/account/Case/comment/audit routes |
| backend/alembic/versions/ | Migration chain through comments; new models need migrations |
| deploy/compose.dev.yaml | Local api/db, not yet web |
| deploy/compose.app.yaml and deploy/cd.py | Production cookies, isolated verification, archive checks, deployment/compatible rollback |
| .gitlab-ci.yml | verify/validate/deploy; MR checks and manually triggered protected-main T14s jobs in the historical configuration |

The real API includes authentication, accounts, Cases, comments, audits, and health checks; use module contracts/latest OpenAPI. `/test/cases` and `/test/mutation` are authentication-dependency probes only. Verify shared release and browser acceptance separately.

### Collaborators

| Area | Contact |
| --- | --- |
| Authentication/accounts/audit | the access maintainer; the integration maintainer for account integration; the case maintainer for Case audit integration |
| Cases/version updates | the case maintainer |
| Calculation/summaries | the rules maintainer; the case maintainer for common filtering semantics |
| Frontend integration | the interface developer, the workflow developer |
| Deployment/permissions | the integration maintainer; actual administrators configure runner/protection. the access maintainer could access runner creation at the recorded time |

Use actual Jira assignments for testing/CD tasks. S01–S06 are scope labels, not Jira keys to put in an MR.

## 2 Prepare your environment

### Install and verify tools

Install Git, uv, Docker Desktop, and an editor. Use Terminal on Mac and Git Bash on Windows. Start Docker Desktop and wait for its engine. Installation links are in §16. Use your own university GitLab account and SSH public key.

```bash
git --version
uv --version
docker version
docker compose version
ssh -T git@gitlab.example.invalid
```

Expect versions, Docker Client/Server, and GitLab's identity greeting. Verify the university host fingerprint on first SSH connection. For Permission denied, configure your public key under the official SSH guidance and check project membership; never send teammates the private key.

### Clone the repository

In GitLab, select Code and copy Clone with SSH. Run from your projects directory, skipping if already cloned. Replace the quoted placeholder with the complete copied address, retaining quotes.

```bash
git clone "FULL_SSH_ADDRESS_COPIED_FROM_PROJECT_CODE" donut
cd donut
git status
```

`donut` is the repository root and should contain README.md. Read README and docs/backend-guide.md first. The authentication skeleton is on main; create your own testing branch from current main.

### Work on your task branch

Check that the worktree is clean. Preserve/coordinate uncommitted work rather than overwriting it. Replace YOUR-KEY with your full assigned Jira key in branches/commits.

```bash
git status
git fetch origin
git switch -c test/YOUR-KEY-ci-baseline \
  origin/main
cd backend
uv python install 3.12
uv sync --locked
```

`uv sync --locked` installs committed lockfile versions and development tools, creating backend/.venv rather than choosing new versions. If Git Bash cannot find uv, reopen the terminal and check PATH. [uv projects](https://docs.astral.sh/uv/guides/projects/)

For later tasks, normally run git switch main and git pull --ff-only origin main before branching. MRs originally based on the skeleton branch need current-main synchronization, diff cleanup, and fresh CI; the remote skeleton branch was deleted after merge.

## 3 Run existing tests

### From backend

Start with the fast mode that does not require PostgreSQL. Unset TEST_DATABASE_URL so fixtures create temporary SQLite files. Production still uses PostgreSQL. The unset command works in Mac Terminal and Windows Git Bash.

```bash
unset TEST_DATABASE_URL
uv run --locked pytest -q -ra
```

The recorded run produced 28 passed, 1 skipped, 1 warning. The skipped test covers PostgreSQL row-lock concurrency; §4 remains required. The warning is a FastAPI TestClient dependency deprecation, to be handled through coordinated dependency updates rather than deleting the lockfile.

### Focus on a failing test

```bash
uv run --locked pytest tests/test_auth.py -v
uv run --locked pytest tests/test_auth.py \
  -k "logout" -v
uv run --locked pytest tests/test_auth.py \
  -k "unauthenticated" -x -vv
```

-v shows names, -k filters, -x stops at first failure, -vv gives detail. Use a focused test for diagnosis and the complete suite before MR submission. [pytest usage](https://docs.pytest.org/en/stable/how-to/usage.html)

| Result | Next step |
| --- | --- |
| passed / dot | Assertions passed; confirm intended commit/database |
| failed / F | Read test name and actual/expected values; diagnose business/test error |
| error / E | Inspect imports, fixtures, connection, migration; test may not have started |
| skipped / s | Read reason and check missing prerequisites such as PostgreSQL |
| no tests ran | Check directory, test_ filenames, and filters |

### Static checks before submission

```bash
uv run --locked ruff format --check .
uv run --locked ruff check .
uv run --locked pyright
```

Recorded results: 34 files already formatted, All checks passed, 0 errors. Fix formatting with uv run --locked ruff format ., then inspect the diff. Resolve lint/types from specific diagnostics.

## 4 Verify database behavior with PostgreSQL

Deactivation/protected-operation concurrency depends on PostgreSQL row locks. CI uses PostgreSQL 17. Run an equivalent local environment at least once so SQLite skips do not conceal critical gaps.

### Start the local database

Return from backend to repository root. The default password is local-development-only and port is 55432; use actual local settings if changed.

```bash
cd ..
docker compose -f deploy/compose.dev.yaml up -d db
docker compose -f deploy/compose.dev.yaml ps
docker compose -f deploy/compose.dev.yaml \
  exec db pg_isready -U donut -d donut
```

Expect healthy db and accepting connections from pg_isready. Otherwise inspect docker compose -f deploy/compose.dev.yaml logs --tail=80 db and resolve readiness first.

### Connect from backend

```bash
cd backend
export TEST_DATABASE_URL=\
postgresql+psycopg://donut:local-development-only@127.0.0.1:55432/donut
uv run --locked pytest -q -ra
unset TEST_DATABASE_URL
```

The recorded run produced **29 passed, 1 warning, no skips**. Each fixture run creates a random donut_test_ schema, migrates it, seeds synthetic users, and removes only that schema afterward. The test identity requires schema-creation permission.

Connect only to your local project development database, never shared Demo/customer databases. Do not put real-password connection strings in Jira, MRs, or screenshots. The shown password is the project local default.

### What migration checks prove

Fixtures run Alembic upgrade head; test_migration_matches_model_metadata checks ORM/migration consistency. CI also runs alembic upgrade head and alembic check in a temporary database. Passing does not establish safe upgrades of all historical data.

For new tables/fields, review migrations, foreign keys, uniqueness, and compatibility with the module author. Add prior-release-to-head integration tests later; do not rewrite deployed migrations to eliminate errors.

## 5 Start the API

TestClient normally needs no running API. Start local services for manual integration. At this baseline Compose contains api/db only; the older api web command does not apply to this file.

### From repository root

```bash
docker compose -f deploy/compose.dev.yaml up -d db
docker compose -f deploy/compose.dev.yaml build api
docker compose -f deploy/compose.dev.yaml run --rm api \
  .venv/bin/alembic upgrade head
docker compose -f deploy/compose.dev.yaml up -d api
docker compose -f deploy/compose.dev.yaml ps
curl -i http://localhost:8000/health/live
curl -i http://localhost:8000/health/ready
```

Both health endpoints should return 200 and status ok. live checks the process; ready also checks database and migration version. A running API with ready 503 is not an acceptable available release.

The Dockerfile uses uv sync --locked --no-dev, so the runtime image lacks pytest, Ruff, and Pyright. The migration command uses installed Alembic; run development tests in the host backend uv environment rather than installing development tools into runtime containers.

### Provision synthetic integration accounts

Use provision only in your development environment. It prompts/confirms passwords without printing them and does not reset existing accounts. This example creates Operations; substitute your own test username.

```bash
docker compose -f deploy/compose.dev.yaml run --rm api \
  .venv/bin/python -m app.modules.accounts.provision \
  --username qa-ops-a --display-name "QA Ops A" \
  --team "Synthetic Operations" --capability operations
```

Open http://localhost:8000/docs for current OpenAPI. Login requires an allowed Origin; writes also require session-bound CSRF. Before frontend integration, prefer pytest login/csrf_headers for API verification.

### Stop local integration

```bash
docker compose -f deploy/compose.dev.yaml stop api db
```

stop preserves database volumes. Do not use down -v to “fix” migrations/data; releases and demonstrations must preserve history too.

## 6 Write your first automated test

### Convert ACs into observable results

Example: unauthenticated current-identity access is rejected with a traceable error. With no session, GET /api/me should return 401 and body request_id matching the response header. Test both status and contract.

Create backend/tests/test_auth_contract.py. conftest.py supplies client; no manually started API/database is needed. [pytest fixtures](https://docs.pytest.org/en/stable/how-to/fixtures.html)

```python
def test_me_error_has_request_id(client):
    # Unauthenticated client
    response = client.get("/api/me")

    assert response.status_code == 401
    body = response.json()
    assert body["request_id"]
    assert body["request_id"] == response.headers["x-request-id"]
    assert "user" not in body
```

```bash
uv run --locked pytest tests/test_auth_contract.py -v
```

The example's key assertions passed against the recorded code. Before submitting it as a learning change, check with the authentication author for equivalent existing coverage. It exercises the real /api/me endpoint.

| Helper | Use |
| --- | --- |
| client | Creates application, supports get/post, retains cookies |
| login(client) | Logs in synthetic Operations with allowed Origin |
| csrf_headers(client) | Uses current CSRF cookie to construct Origin/X-CSRF-Token |
| runtime | Test user IDs, session factory, controllable clock |
| runtime["clock"].advance(...) | Simulates expiry without waiting 30 minutes/eight hours |

### Verify the test detects errors

For local practice only, temporarily change expected 401 to 200 and observe FAILED, then restore 401 and pass. Check the diff before submission for intentional failures. Keep each test focused on one behavior with independent data and business/database assertions. Do not call another test for inherited state or copy the implementation formula as the expected answer.

## 7 Turn six business areas into a test plan

This plan follows README S01–S06 and backend contracts. S01 has existing authentication tests; other areas connect to real routes as module MRs arrive. It is a coverage plan, not proof of final AC satisfaction; actual Jira/latest contracts govern.

| Scope | Minimum behavior | Suggested tests/collaboration |
| --- | --- | --- |
| S01 login/shared access | Correct/incorrect login, 401, same-team sharing, other-team 404, Admin not automatically Operations, logout/expiry/CSRF | Existing test_auth.py; the access maintainer/frontend; real sharing in Case module |
| S02 creation | Required fields, later calculation inputs, unique server Payment ID, idempotent retries, changed-content conflict | Proposed test_cases.py; the case maintainer/the interface developer |
| S03 workspace | Consistent list/filter/summary, detail authorization, empty/pagination/errors, same-team visibility | Proposed test_workspace.py; the case maintainer/the rules maintainer/the workflow developer |
| S04 updates/history | expected_version conflict, no overwrites on failure, atomic business/audit, append-only history, preserved UI draft | Proposed test_case_updates.py; the case maintainer/the access maintainer/the workflow developer |
| S05 calculations | Decimal/rounding/rule versions; missing/cross-period/zero/negative review cases; explicit recalculation; old results | Proposed test_calculations.py; the rules maintainer/frontend |
| S06 accounts | Separate account_admin, reason, last-admin protection, all-session revocation, fresh login after reactivation | Proposed test_accounts.py; the access maintainer/the integration maintainer/frontend |

### Three test layers

- Pure business tests, such as hours and two rates producing independently expected amounts, preferably without HTTP/database.
- API/database tests with TestClient/PostgreSQL for authorization, contracts, persistence, transactions, constraints.
- Real-browser acceptance for login/create/refresh/conflict recovery and UI/API consistency.

Record setup, action, expected, actual, environment, commit, evidence. Unimplemented or undecided behavior is blocked with a named dependency, never passed.

## 8 Design key business tests

### Use confirmed examples for expected amounts

The Demo convention rounds hours × agreed rate and hours × EA rate separately to cents with ROUND_HALF_UP, then subtracts. Example: 100 hours, agreed 50.00, EA 45.00 → 5000.00 − 4500.00 = 500.00. Represent both input amounts and output amounts as decimal strings.

Boundary example: 0.5 hours and rates 1.01/1.00 → 0.51/0.50 → difference 0.01. These are synthetic test values, not customer rates. After confirming the rule version, retain fixed expectations instead of calling implementation code to derive expected.

Also cover missing hours, cross-period rules, zero/negative differences, and a new version after changed-input recalculation. the rules maintainer and the Product Owner must confirm precision, maximum values, and date boundaries. Record unresolved decisions rather than inventing business limits.

### Check idempotency and version conflicts in the database

Submit the same content twice as the same user with the same `Idempotency-Key`. Both requests must return the same Case, and the database must contain only one business creation. Reuse that key with different content and verify that the request is rejected according to the agreed contract.

Have clients A and B read the same Case version. Let A update it successfully, then have B submit an update with the old `expected_version`. B must receive HTTP `409` with `CASE_VERSION_CONFLICT`. Read the database and confirm that A's saved result remains unchanged.

In the browser, B's draft must remain visible alongside the latest saved data so the user can decide how to proceed. A generic failure message followed by clearing the draft is not acceptable.

### Business writes and audits succeed together

After updates, check fields, version, audit actor, and changed values. Inject audit failure and confirm unchanged business fields/version and no partial history. Ask module authors for narrow failure-injection interfaces rather than widespread low-level connection monkeypatching.

Deactivate an account and check two already-authenticated clients both receive 401. Reactivation does not restore old sessions; require login. Verify last-administrator protection and concurrent deactivation on PostgreSQL.

### Align with module owners

At the original test-design baseline, cases/audit/calculations/account-status routes were not yet registered. Implement API tests once their implementation/contracts exist. If design and implementation differ, identify the conflicting AC/contract; do not change assertions to accept faulty behavior merely to turn tests green.

## 9 Frontend and Demo acceptance

After backend tests, jointly verify real pages with frontend members. The original baseline had no runnable web service; execute this plan after UI/business API integration. Use synthetic accounts/data, not actual customer payroll information.

| Step | Action | Observable result |
| --- | --- | --- |
| 1 | Operations A login | A identity; session survives refresh |
| 2 | Submit required Case inputs | Server Payment ID; success corresponds to persistence |
| 3 | Refresh/reopen details | Same Case and submitted values |
| 4 | Same-team Operations B login | Same Case readable; viewing does not change owner |
| 5 | Update fields/read history | New version and event together; actual actor recorded |
| 6 | Complete inputs/run fixed example | Confirmed amounts, rule/input snapshots |
| 7 | Logout/revisit protected page | Login required; API rejects old session |

Error paths:

- Two browsers/accounts submit the same old version: later update conflicts without overwriting saved values or losing its draft.
- Administrator deactivates a logged-in user: old sessions fail, reactivation requires new login; other-team users cannot read the Case.
- Missing calculation inputs or cross-rate periods show the agreed review outcome, never a fabricated successful amount.

Record date, device/browser, environment URL, deployed commit or image digest, AC, actual result, screenshots showing inputs/outputs. Keep only necessary request_id/error codes in API logs. UI success with API failure or refresh data loss is a failure for the responsible module author.

API automation does not prove browser cookies, interactions, or HTTPS. Choose future browser E2E tooling together after frontend tooling/selectors stabilize; do not add nonexistent npm/Playwright startup commands to this historical setup.

## 10 Understand GitLab CI

The CD MR !7 configuration has verify/validate/deploy stages. This authentication excerpt illustrates command order; a failure normally prevents later commands in the job. Actual repository configuration governs complete jobs/triggers.

| Job | Behavior/triggers |
| --- | --- |
| backend-checks | MR/default branch formatting, lint, types, PostgreSQL migrations/tests, OpenAPI |
| delivery-checks | MR/default branch release configuration/archive tests and Python compilation |
| cd-validate-t14s | Ordinary protected-default pipeline after browser integration; dedicated-runner isolated image/stack verification |
| deploy-demo | Automatically after same-pipeline CD verification; failure fails pipeline; no MR/nightly deployment |

```yaml
stages: [verify, validate, deploy]

backend-checks:
  stage: verify
  image: python:3.12-slim
  services:
    - name: postgres:17-alpine
      alias: postgres
  variables:
    POSTGRES_DB: donut_ci
    POSTGRES_USER: donut_ci
    POSTGRES_PASSWORD: ephemeral-ci-only
    DONUT_ENVIRONMENT: test
    DONUT_DATABASE_URL: >-
      postgresql+psycopg://donut_ci:ephemeral-ci-only@postgres:5432/donut_ci
    TEST_DATABASE_URL: >-
      postgresql+psycopg://donut_ci:ephemeral-ci-only@postgres:5432/donut_ci
    UV_CACHE_DIR: $CI_PROJECT_DIR/.uv-cache
  cache:
    key:
      files: [backend/uv.lock]
    paths: [.uv-cache/]
  script:
    - python -m pip install uv==0.12.17
    - cd backend
    - uv sync --locked
    - uv run ruff format --check .
    - uv run ruff check .
    - uv run pyright
    - uv run alembic upgrade head
    - uv run alembic check
    - uv run pytest
    - uv run python -m app.export_openapi > openapi.json
  artifacts:
    paths: [backend/openapi.json]
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
```

Both database URLs use equivalent YAML folded scalars. postgres is the CI service alias, not localhost. Credentials are for this disposable service. Cache accelerates downloads; artifacts retain output. [GitLab YAML](https://docs.gitlab.com/ci/yaml/)

## 11 Run checks in GitLab

### Verify runners and triggers

Open Settings → CI/CD → Runners. Ask a Maintainer/Owner if you lack access. backend-checks needs image/PostgreSQL-service support; an ordinary Shell Runner does not automatically launch these YAML services. T14s uses its own protected Shell Runner for CD. [Runners](https://docs.gitlab.com/ci/runners/)

Tags must match and permit the MR branch. Administrators keep MR runners separate from shared-host deployment runners. Do not expose deployment credentials to fix a pending MR job.

Use Build → Pipeline editor → Validate or instance CI Lint. Commit configuration on your branch, then open an MR. Rules allow MR events/default branch; pushing a feature branch alone may create no pipeline. [MR pipelines](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/)

### Inspect the latest run

- Open MR → Pipelines or Build → Pipelines and compare SHA with the latest commit. The merge request label identifies an MR pipeline.
- Inspect backend-checks/delivery-checks individually: passed means executed successfully, pending means waiting, skipped means not run. Historical instructions required manual T14s execution on protected main; current automatic behavior is documented in §14 and T14s CD.
- Read commands/errors in logs and download OpenAPI artifacts. Configuration/CI Lint success alone does not prove test execution.

An ordinary MR pipeline checks its source branch, not automatically the result against latest main. Recheck after main updates and verify the post-merge default pipeline.

### Add visible test reports

The following is the original proposed change, requiring an MR and verification rather than claiming it was already enabled: replace the pytest script line and artifacts block, retaining other command order.

```yaml
# Replace the pytest line in script
    - uv run pytest --junitxml=reports/junit.xml

  artifacts:
    when: always
    paths:
      - backend/reports/junit.xml
      - backend/openapi.json
    reports:
      junit: backend/reports/junit.xml
```

JUnit exposes passed/failed/skipped tests. when: always retains available reports after failure. If formatting/types/migrations fail first, pytest never runs and junit.xml is absent. OpenAPI may also be absent after test failure. [JUnit reports](https://docs.gitlab.com/ci/testing/unit_test_reports/)

## 12 Submit your testing and CI MR

### Check from backend first

```bash
uv run --locked ruff format --check .
uv run --locked ruff check .
uv run --locked pyright
uv run --locked pytest -q -ra
cd ..
git status
git diff
```

State the pytest database in the MR; complete regression includes PostgreSQL. These paths illustrate “first test + JUnit configuration”; stage only files actually changed for this task.

```bash
git add backend/tests/test_auth_contract.py .gitlab-ci.yml
git diff --cached
git diff --cached --check
git commit -m "test(YOUR-KEY): add auth contract and CI report"
git push -u origin test/YOUR-KEY-ci-baseline
```

Inspect staged diff. Do not commit .env, .venv, test databases, caches, or real credentials. The authentication skeleton merged into main; synchronize/clean/reverify older skeleton-based MRs.

### Create an MR in the browser

Code → Merge requests → New merge request. Select your testing branch as Source and actual integration branch, usually main, as Target. Include the real Jira key and at least one non-author reviewer; invite affected authentication/model/deployment owners.

Describe ACs, tests, CI changes, commands, database/commit, passes/skips, unrun checks/reasons. Keep Draft while waiting on dependencies or fixes.

### Reuse the English template

Use the repository [MR template](../.gitlab/merge_request_templates/default.md): Jira, Changes, Acceptance criteria, Verification, Impact, Review. After it merges to main, select **Choose a template → default**, or copy the file if not populated. Replace To fill in, use N/A/None where appropriate, and check only evidenced completed items.

### Review and main updates

Edit, retest, commit, and push on the same branch to update the MR. With committed changes and a clean worktree, git fetch origin and git merge origin/main are available; resolve conflicts and rerun affected tests. Do not hide problems with force pushes or deleted tests.

### When is it Done?

A non-author reviews the MR, latest required checks pass, and an authorized member merges under project rules. Record actual Merged status/version. Tasks including deployment/business acceptance still require §14's deployed result and AC evidence; push or merge alone is insufficient.

## 13 Investigate pipeline failures

Locate the first failing command and the preceding concrete exception, not just final exit code 1. Record pipeline URL, commit, command, error, environment; reproduce under equivalent conditions.

| Symptom | Diagnosis/action |
| --- | --- |
| No pipeline | Committed root CI file, rules, MR existence, configuration at that SHA |
| pending/stuck | Runner online/tags/protection/capacity; contact administrator |
| Image pull failure | Tag, registry reachability, network; retry confirmed infrastructure faults |
| uv sync --locked failure | Lock/download error; author updates pyproject/lock for dependency changes, do not remove --locked |
| Ruff failure | File/line format/import/lint; inspect automated-fix diff and recheck |
| Pyright failure | Signatures, optional values, types; do not broadly suppress errors |
| PostgreSQL unavailable | postgres:5432, services, variables, readiness; never substitute shared Demo |
| Alembic failure | Heads, model imports, constraints; model author resolves omissions/conflicts |
| pytest assertion | Test/actual/expected; business author fixes behavior, test author fixes setup/assertions |
| Local pass/CI failure | Compare SHA, Python, lock, variables, PostgreSQL versus SQLite; run PostgreSQL |
| Skips/no reports | Read skip reasons/earlier commands; unexecuted pytest is not a pass |

### Fix versus retry

Code/configuration changes need a new commit/pipeline. Retry reruns the original job/commit and is appropriate for confirmed transient infrastructure faults, not assertions/migrations. Do not add allow_failure to required checks, delete failing tests, or describe skipped as passed. Retain failure evidence, blocker, next collaborator, and keep the MR waiting when unresolved.

## 14 Connect CI to shared Demo deployment

Current configuration supplies T14s image builds/isolated verification, compose.app.yaml, automatic deployment, and rollback. Administrators maintain runner, protected branch, HTTPS, private configuration. Ordinary protected-main pipelines verify/deploy automatically; green MRs/nightly schedules establish checks only.

| Stage | Work | Evidence |
| --- | --- | --- |
| 1 Checks | Required MR/default checks | Latest commit and PostgreSQL tests pass |
| 2 CD verification | Automatic cd-validate-t14s after ordinary protected-main checks; build/archive/isolated stack, no registry required | Manifest/validation.json, real migrations/gateway/login/CSRF/old-session rejection, cleanup |
| 3 Automatic deployment | deploy-demo after same-pipeline verification; HTTPS/private environment ready | Identical verified image content IDs, backup/migration/start logs; failure fails pipeline |
| 4 Acceptance | Same built image, readiness, business flow | URL, commit, digest, migration, health, AC results |
| 5 Recovery drill | Previous image, database backup, migration compatibility/recovery | Tested rollback/restoration, result and owner |

T14s jobs use protected-default rules, when: on_success, environment, resource_group; MRs/nightly schedules exclude them. Tag donut-cd; Protected/Locked, Run untagged off. Enter registration tokens locally on the server. See [T14s CD](t14s-cd.md); actual runner/job records establish state. [Deployments](https://docs.gitlab.com/ci/environments/deployments/)

### Operating existing deployment jobs

- Confirm target, latest-main SHA, required checks/review, and administrator backup/compatibility checks.
- After merge, follow automatic deploy job environment/logs. Diagnose failures before authorized retries.
- Verify actual commit/digest, HTTPS/readiness, login/create/refresh and ACs, not just a green job.
- Record failed acceptance with version/errors and recover under verified procedures. Check database compatibility before rollback; do not blindly alembic downgrade.

Use controlled jobs for project containers. Administrators retain host SSH/sudo/Docker socket/global-container/Tailscale control. Releases preserve database, audit history, and Tailscale volumes.

## 15 Daily collaboration

### Four initial milestones

| Milestone | Delivery |
| --- | --- |
| Environment works | Version commands, skeleton checkout, recorded SQLite/PostgreSQL results |
| Tests can be written | One useful real-API test demonstrating failure/restoration/pass |
| CI runs | Reviewable testing/CI MR, latest commit passes on runner, failure diagnosis method |
| Business acceptance | AC mapping for six areas, real flows when available, explicit deployment gaps |

### Minimum module-owner inputs

Request Jira/full ACs, MR/commit, interfaces/error codes, synthetic examples with independent expectations, migrations, local run instructions, dependencies, known gaps. Confirm unclear rules with PO/module owner before assertions.

### Daily order

Review waiting MRs/failed pipelines and integration blockers, then add tests for new behavior. After shared API/model/authentication/migration changes, rerun affected tests and PostgreSQL regression. Perform full flows with frontend before release and attach acceptance evidence to the actual Jira task.

### Verification record template

```text
Task and AC: <actual key and acceptance scope>
Test version: <commit SHA and MR link>
Environment: <local SQLite / local PostgreSQL / CI / Demo URL>
Execution: <actual commands or browser steps>
Results: <passed / failed / skipped / blocked, counts and reasons>
Evidence: <pipeline, job, report, or screenshot links>
Gaps: <unimplemented interfaces, unconfirmed rules, unrun checks>
Next: <who supplies what, fixes needed, recheck timing>
Conclusion: <testing task complete / fixes pending / deployment acceptance pending>
```

### Bug reports

Use a concrete trigger, such as “Two users saving the same old version overwrite committed values.” Include version/environment, account/data prerequisites, reproducible steps, expected/actual, request_id, screenshots, Story/MR. Avoid vague “backend broken” or “CI bad” reports.

Testing owners make checks/evidence reproducible and traceable. Module authors fix business errors, reviewers check changes, PO confirms business ACs, and administrators maintain release environments.

## 16 Project entry points and references

### Project materials

University GitLab DONUT project

README.md covers initial scope/baseline; docs/backend-guide.md covers owners/APIs/transactions/authentication/deployment; workspace docs/team-development-workflow.md covers Git/MRs. After skeleton submission, update checklists against actual code, OpenAPI, CI, and current Jira ACs.

### Recorded verification

7 October 2026, Sydney; authentication commit fa844cb. Formatting/lint passed, Pyright 0 errors. SQLite: 28 passed/1 skipped; local PostgreSQL 17: 29 passed/no skips; each had one TestClient dependency-deprecation warning. OpenAPI and key /api/me example assertions passed. MR !3 subsequently merged this into main (907ccb65); post-merge main pipeline #3173742 Passed.

These results apply to the authentication skeleton. Before delivery, fa844cb's CI image correction was synchronized and post-merge main CI checked. Shared Demo, frontend E2E, and unimplemented module acceptance remained outstanding and require actual latest-version records. Record your own results when executing startup/deployment instructions.

### Installation and setup

- [Git installation](https://git-scm.com/downloads/)
- [uv installation/PATH](https://docs.astral.sh/uv/getting-started/installation/)
- [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/)
- [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/)
- [GitLab SSH keys and verification](https://docs.gitlab.com/user/ssh/)

### Official references

1. [uv projects and lockfiles](https://docs.astral.sh/uv/guides/projects/)
2. [pytest execution/filtering](https://docs.pytest.org/en/stable/how-to/usage.html)
3. [pytest fixtures](https://docs.pytest.org/en/stable/how-to/fixtures.html)
4. [GitLab CI YAML](https://docs.gitlab.com/ci/yaml/)
5. [GitLab runners](https://docs.gitlab.com/ci/runners/)
6. [MR pipeline triggers/scope](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/)
7. [JUnit reports](https://docs.gitlab.com/ci/testing/unit_test_reports/)
8. [Deployments/environments](https://docs.gitlab.com/ci/environments/deployments/) and [resource-group serialization](https://docs.gitlab.com/ci/resource_groups/)

The university instance may use another GitLab version; Build/CI/CD/menu labels may differ. Locate Pipeline, Job, Runner, and MR in the current interface.
