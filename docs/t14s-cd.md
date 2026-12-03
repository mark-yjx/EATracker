# T14s CD Verification and Shared Demo Deployment

This configuration adds automatic candidate verification (`cd-validate-t14s`) and shared deployment (`deploy-demo`) to existing frontend/backend CI, covering main's frontend, Cases, comments, and production database permission checks. T14s jobs can run in GitLab only after the code enters protected main and the dedicated runner is registered. MR status, runner availability, isolated verification, and successful shared deployment are separate facts established by their actual pages and reports.

## Job execution

| Job | Location | Behavior |
| --- | --- | --- |
| backend-checks, frontend-checks, delivery-checks | Existing university runners | Backend tests/migrations, frontend types/tests/builds, and CD configuration tests; available to MRs |
| cd-validate-t14s | Dedicated T14s runner | Builds linux/amd64 API and frontend gateway images; exports archives and SHA256; starts isolated PostgreSQL; migrates and checks model drift; runs real bootstrap twice to configure restricted accounts and verify unchanged data/calculation history; checks non-owner API startup, calculation/history reads, rejection and repair of permission violations; checks homepage/assets, Case creation/idempotency/history/comments, login, Secure Cookie, CSRF, and post-logout replay; cleans up the temporary stack |
| deploy-demo | Same T14s host | Loads only verified images for the same commit; backs up the existing database; migrates and starts the shared application; checks readiness and commit through real HTTPS; records current and previous versions |

T14s jobs accept only the protected default branch, use the `donut-cd` tag, and serialize through one `resource_group`. MR branches and nightly schedules do not run on T14s. Ordinary main pipelines automatically start `cd-validate-t14s` after backend, frontend, delivery, and browser integration checks. Failure fails the pipeline; an offline runner leaves the job waiting.

`deploy-demo` starts automatically after T14s verification succeeds in the same pipeline. The script rechecks the verification record and complete image/configuration archive, then backs up, migrates, deploys, and verifies the actual HTTPS version. Deployment failure fails the pipeline. Ordinary protected-main pipelines succeed only after deployment completes. Green MRs and nightly schedules establish only their own checks, not a shared Demo update. Automatic deployment does not replace business acceptance.

Creating a runner, registering it on T14s, and granting main merge/environment deployment permissions are separate operations. Creation requires the relevant GitLab administrative privileges; registration takes the token and sudo locally on the host. After authorized members review and merge main, the dedicated runner verifies and deploys automatically. If the environment is protected, the pipeline triggerer must also satisfy its deployment permissions. Team members do not need host SSH private keys or database passwords. [GitLab deployment permissions](https://docs.gitlab.com/ci/environments/protected_environments/)

At the time of this configuration, the university project did not show a Container Registry entry. This implementation uses a private image archive cache on T14s, requiring neither a new registry nor an uploaded host SSH private key. GitLab artifacts contain only manifests and verification/deployment JSON; large image archives remain on T14s. Image content IDs identify a version without relying on mutable latest tags.

## One-time administrator setup

Use these steps when preparing the host or rebuilding its runner. The target requires Docker, Python 3.11+, and a dedicated `gitlab-runner` service. Docker group membership gives the runner capabilities equivalent to host root and requires explicit host-owner approval.

1. A GitLab Maintainer/Owner creates a dedicated runner under **Settings → CI/CD → Runners → New project runner**: tag `donut-cd`, Run untagged off, Protected on, locked to this project, maximum job duration 1800 seconds. Initially keep it Paused until host configuration is checked. Protect main and review code before it enters main. Do not run other projects or MR code on this runner. The account used during setup could open the creation form; actual permissions depend on current GitLab settings.
2. Prefer the [official GitLab Ubuntu installation instructions](https://docs.gitlab.com/runner/install/linux-repository/). During preparation without sudo, download and verify the [official standalone binary](https://docs.gitlab.com/runner/install/linux-manually/) into `bin/gitlab-runner` in the preparation directory, with the official SHA256 in adjacent `bin/runner.sha256`. The script verifies it again and installs it during the sudo phase. Enter the registration token locally on T14s, never in chat, Jira, or the repository.
3. Review `deploy/prepare-t14s.sh`, then run `sudo bash deploy/prepare-t14s.sh` from the T14s repository copy. It registers the separate `gitlab-runner-donut` service and generates a mode-600 database environment file with separate owner/runtime passwords, preserving existing runner configuration. If an existing private environment file lacks a runtime password, the owner must add it locally without overwriting the owner password.
4. In GitLab, confirm Online, Protected, Locked, matching tags, and Run untagged off. First ensure shared HTTPS and private environment configuration are ready. An ordinary protected-main pipeline automatically checks, verifies, and deploys in sequence. Confirm `status: passed` and `cleanup: completed` in `validation.json`, and the deployment record from `deploy-demo`. Nightly schedules still run only ordinary checks.

The runner's private configuration includes these non-secret paths; registration configures the first three. An administrator may also set them as protected CI/CD variables.

| Variable | Purpose |
| --- | --- |
| DONUT_CD_RELEASE_ROOT | Private version cache on T14s |
| DONUT_DEPLOY_ROOT | Shared application deployment state and database backups |
| DONUT_DEPLOY_ENV_FILE | Absolute path to the private database configuration file, mode 600 |
| DONUT_DEMO_URL | Actual shared HTTPS origin without a trailing slash; required only for shared deployment |

For CD verification alone, the script prepares the first three variables. Neither `DONUT_DEMO_URL` nor completed project Tailscale login is required. Verification uses random `donut-cd-*` projects, networks, and database volumes with synthetic rates, accounts, Cases, and calculations. It neither connects to the shared database nor publishes host ports. It executes the packaged `bootstrap_runtime.py`; after initial and repeated execution, an independent `donut_runtime` connection verifies full production permissions and compares PostgreSQL data snapshots to confirm bootstrap did not overwrite business data or calculation history. It then grants an intentionally invalid calculation-column privilege only in the temporary database, verifies that production permission checks and API startup reject it, and repairs/rechecks through real bootstrap. Cleanup removes only resources created for this run and retains images for deployment.

## Additional shared deployment requirements

Application Compose is managed separately from existing Tailscale Compose. The application joins `donut-demo_edge`, preserving the Tailscale container and state volume. The database volume is fixed as `donut-demo-app-postgres`; first deployment stops for administrator review if an unrecorded database with that name already exists.

Complete the project Tailscale node's existing login, node approval, and team access policy first, then configure private HTTPS to `http://web:8080` using `deploy/tailscale-serve.template.json`. Replace the template FQDN with the actual node name and leave `AllowFunnel` empty. The gateway serves the frontend build, SPA routes, `/api/`, `/health/`, and `/__version`; missing static assets return 404. Images fix `VITE_DESIGN_REVIEW=0`. Passing homepage/API checks still requires actual browser acceptance; frontend pages without API integration do not thereby become completed Stories.

The shared database uses two accounts: `donut` for one-time migrations/configuration and `donut_runtime` for the long-running API. Reapply business-table privileges after each migration, retain only SELECT/INSERT on audit tables and SELECT on the Alembic version table, then check production permissions through a real runtime login. Failed permission checks prevent new API/web startup. The API container does not contain the owner password.

After confirming the real HTTPS entry point and setting `DONUT_DEMO_URL`, ordinary protected-main pipelines automatically run `deploy-demo` following successful T14s verification. The script requires normal TLS certificate validation and an exact match between `/__version` and the current commit. A started job or healthy container alone does not establish deployment.

The gateway disables access logs and limits login requests; the application retains production Secure/HttpOnly cookies. Since the project reverse proxy may share a source IP, current login limiting protects the entry point rather than individual accounts. Do not print database passwords, cookies, password request bodies, or registration tokens in proxy or runner logs.

### Optional demo account prefill

The login page can read synthetic demo accounts explicitly published by an administrator from same-origin `/demo-access.json`, prefilling the first role and allowing switching. Users must still click Sign in and pass normal authentication. Late configuration does not overwrite manual input, and failed passwords are cleared. Without this file, ordinary login remains available.

Only in an authorized demo environment, set `DONUT_DEMO_ACCESS_DIR` in private deployment configuration to an existing absolute directory containing `demo-access.json`. Its format is `{"accounts":[{"label":"Demo Operations","username":"<synthetic-demo-user>","password":"<demo-only-password>"}]}`. The container must be able to read the directory and file. The file is public demo material and must contain only dedicated synthetic accounts, never personal, administrator, or other-environment credentials. The gateway exposes only this fixed JSON path with no-store. The directory mounts read-only; configuration and actual passwords stay out of Git, images, and CI artifacts. Each Demo environment configures its own accounts.

## Rollback and failure handling

The script retains the previous image and a gzip backup of each existing database, without automatically deleting images, backups, or shared volumes. Migration or HTTPS verification failure stops deployment and preserves the failure state. Database migrations do not roll back atomically with container updates.

Run a compatible application rollback as the deployment account on T14s:

```bash
python3 deploy/cd.py rollback \
  --root "$DONUT_DEPLOY_ROOT" \
  --env-file "$DONUT_DEPLOY_ENV_FILE" \
  --url "$DONUT_DEMO_URL"
```

Application rollback requires consistency between current records, the previous version, and the database's actual Alembic revision. Rollback across migrations requires administrator compatibility review or approved backup restoration; `alembic downgrade` is not run automatically. Administrators manage backup cleanup under their retention policy. CD does not run global Docker prune.

## Local checks

```bash
python3 -m unittest discover -s deploy/tests -v
python3 deploy/cd.py build --release /tmp/donut-cd-release --revision "$(git rev-parse HEAD)"
python3 deploy/cd.py validate --release /tmp/donut-cd-release --revision "$(git rev-parse HEAD)"
```

Configuration tests require PyYAML 6.0.3. Docker verification requires Python 3.11+ and Docker Compose; backend dependencies and the Node 22/pnpm frontend build run inside images. `.dockerignore` allows only frontend source and gateway configuration into the web build context. Build images from committed source; after fixes, verify again using a new commit and release directory.

Team members do not need Tailscale to submit MRs or view university CI. Access to private shared Demo uses each member's authorized Tailscale account. The owner manages host SSH, runner configuration, and database passwords without distributing them to the team.

Design references: [GitLab deployment safety](https://docs.gitlab.com/ci/environments/deployment_safety/), [manual jobs](https://docs.gitlab.com/ci/jobs/job_control/), and [Shell runner security limitations](https://docs.gitlab.com/runner/executors/shell/).
