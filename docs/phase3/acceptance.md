# Phase 3 acceptance and deployment gate

The required `phase3-acceptance` CI job runs the integrated A01–A30 matrix against disposable PostgreSQL and the real application. Deployment depends on this job, the ordinary browser integration suite, all backend shards, frontend checks and delivery checks. A checked box or an older report is not an acceptance result; use the manifest, JUnit and screenshots from the exact pipeline commit.

The baseline is merged Phase 3 main (`ff860d40`) plus the acceptance fixes in this change. Historical reports in `evidence/local-20261030.json` and `evidence/local-20261031.json` describe earlier incomplete combinations. Their failures and missing features are not the status of the current source.

## What is exercised

- Original email body, CSV, XLSX, digital PDF, scan and mixed attachments, retained provenance, manual review when extraction cannot safely run, distinct request/payment classification, and a replaceable receiving address with old-envelope rejection. The browser test receiver is loopback-only and synthetic; external SMTP delivery remains an environment-specific service.
- Explicit Case identity and allocation, retained source conflicts, comparable versus unknown/partial/different-currency values, complete empty coverage, stale calculations, one-cent and $200 differences, and threshold boundary semantics.
- Renamed/reordered repeats, human keep-separate decisions, distinct equal payments, $3,600 partial/full allocation, multiple instalments and source-based independent Case outcomes.
- Immutable source correction proposals and independent review; the approved source becomes the effective projection while the original deliveries remain. No extra payment or allocation is created. Changed source evidence marks outstanding allocation proposals Needs update. Resubmission retains its original concern and material editors.
- Transactional concurrent allocation and completion, durable losing drafts, unknown-result recovery, idempotent audit and lifecycle effects, whole-group rollback and source-change races.
- Evidenced Paid and explicit Reconciled, protected one-cent corrections, independent review, return/reject/preserve-original outcomes, exact A/B reopening with unchanged C, and final-payment invalidation back to Payroll Processing.
- Ordinary Operations Archive at Paid/Reconciled, Supervisor Restore, archived review blocking, retained overdue tasks and original ineligible ownership, Needs assignment, late-payment evidence and independent findings.
- Field-level explanations that work without color, accepted-difference history, DD/MM/YYYY input, retained pure dates and timestamp labels at Sydney desktop and 390px Shanghai settings.

The machine-readable bindings are in [acceptance-matrix.json](acceptance-matrix.json). Backend checks combine the acceptance modules with the lifecycle regression module; real browser checks cover intake, source allocation, comparison, review and completion. Setup uses synthetic accounts and Case preparation through normal API endpoints. Financial UI journeys use real uploads and HTTP services, without route mocks. The explicit empty-export scenario uses the supported export API and then checks the displayed result.

## Reproduce

Provision a disposable `donut_e2e` PostgreSQL database, set `DONUT_ENVIRONMENT=test`, set `DONUT_DATABASE_URL` and `TEST_DATABASE_URL` to that database, and set `DONUT_ALLOWED_ORIGINS` to `["http://127.0.0.1:4173"]`. From `backend`:

```sh
uv sync --locked
uv run alembic upgrade head
uv run python -m scripts.seed_e2e
```

From `frontend`, install locked dependencies and Chromium, run the typecheck and build, then:

```sh
PHASE3_SYNTHETIC_ENV=1 PHASE3_MANAGED_SERVERS=1 \
PHASE3_USER=ci-e2e-ops PHASE3_PASSWORD=synthetic-ci-e2e-only \
pnpm exec playwright test --config playwright.phase3.config.ts
```

The managed server uses `scripts.serve_phase3`, which refuses any environment other than the disposable local/CI test database. It configures a synthetic replacement recipient and a synthetic receiver credential. No mailbox credentials or external email are used.

From the same backend checkout:

```sh
uv run python -m scripts.phase3_acceptance --strict \
  --browser-junit ../frontend/test-results/phase3-junit.xml \
  --typecheck-exit-code 0
```

Pass the **actual** frontend typecheck exit code. Strict certification requires Linux for resource-limited digital-PDF extraction, PostgreSQL, both browser projects, every bound test, no skipped/failing checks, and no remaining scenario conditions. macOS/SQLite runs remain useful supporting checks but cannot certify the full matrix.

CI retains the manifest, source hashes, JUnit and browser screenshots. Set PHASE3_TRACE=1 for an isolated diagnostic run; full post-login traces are opt-in because duplicated successful traces exceeded the GitLab artifact upload limit. Backend shards increased from four to six because main pipeline #3230009 exceeded the shared runner's ten-minute limit. The coverage verifier checks that all six shards jointly cover the complete collection.

## Runtime release verification

The protected-main pipeline validates a new release on T14s, backs up the existing database, migrates and applies runtime grants, then deploys and checks the shared HTTPS endpoint. Verify the actual revision and health after deployment, then inspect the delivered workspace and relevant financial workflows. Record the pipeline, deployment manifest and browser evidence separately from local acceptance.

Migration `0031_payment_source_reviews` adds append-only source decisions. Runtime access remains SELECT/INSERT only; UPDATE/DELETE/TRUNCATE are blocked. Downgrade refuses to discard recorded decisions. Once decisions have been recorded, any application rollback must understand the effective-source projection.
