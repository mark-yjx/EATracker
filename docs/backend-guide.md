# DONUT Backend Development and Tailscale Deployment Guide

**v1.2 · Team edition · 2026-10-07 · Backend and deployment development guide**

**Implementation update (2026-10-12):** Authentication, accounts, Cases, audits, comments/reactions, Above EA calculations, frontend, and production database permission checks are implemented. Ordinary protected-main pipelines automatically deploy shared Demo after CI and isolated T14s verification; MRs and nightly schedules do not deploy it. Establish runner state, shared HTTPS revision, and browser acceptance independently from actual evidence. See [README](../README.md), [calculation API](calculations-api.md), and [T14s CD](t14s-cd.md).

The project is a FastAPI modular monolith, initially using synchronous database access, server sessions, and PostgreSQL. Shared Demo runs in project Docker containers through the dedicated donut-demo Tailscale node. Development uses Jira, technical designs, GitLab MRs, and CI/CD.

## Development baseline

| Area | Choice | Requirement |
| --- | --- | --- |
| Application | FastAPI and Uvicorn | Business-module APIRouters; initially one worker |
| Contracts | Pydantic v2 and pydantic-settings | Separate input/output models; runtime configuration |
| Database | PostgreSQL | Separate local databases; persistent shared Demo data |
| Data access | SQLAlchemy 2.x and psycopg 3 | Synchronous Session and def database routes |
| Migrations | Alembic | Review before applying; preserve applied revisions |
| Authentication | Server sessions and HttpOnly cookies | Store session digests in PostgreSQL; preserve upgrade boundaries |
| Suggested tools | uv, Ruff, Pyright | Locked dependencies, formatting, static types in CI |
| Deployment | Docker Compose and Tailscale | Private HTTPS entry; internal API/database networks |

Select dependency versions centrally and commit lockfiles. This table describes the baseline and recommendations; actual installation, migration, and CI status is covered under Docker project environment and deployment topology.

### First-version scope

S01–S06 cover login, Case creation, workspace, updates/history, bounded calculation examples, and account deactivation/reactivation. Calculation inputs may be completed later. EA rates come from preset backend rules and are read-only in the frontend; periods spanning rates require review.

### Deliver a complete flow first

Login → GET /api/me → create Case → receive server-generated Payment ID → refresh and read the persisted Case. Then add version conflicts, atomic audits, calculations, and account deactivation.

## Module boundaries and ownership

Divide one FastAPI application by business responsibility: routes handle HTTP, services handle business rules, and queries/models handle database access. Modules communicate through explicit inputs/outputs and narrow interfaces. [1](https://fastapi.tiangolo.com/tutorial/bigger-applications/)

| Module | Responsibility | Owner / collaboration |
| --- | --- | --- |
| `auth` | Login, logout, sessions, Principal | the access maintainer |
| `accounts` | Status, administrator protection, development provisioning | the access maintainer; the integration maintainer integration |
| `cases` | Creation, Payment ID, idempotency, lists/details, versions | the case maintainer |
| `audit` | Event contract and append within business transactions | the access maintainer; the case maintainer integration |
| `calculations` | Rules, deterministic calculations, snapshots | the rules maintainer |
| Workspace queries | Consistent authorization/filtering for lists and summaries | the case maintainer; the rules maintainer |
| Frontend API integration | Pages, field errors, sessions, conflict recovery | the interface developer; the workflow developer |
| Deployment/runtime | Compose, environments, Demo accounts, release integration | the integration maintainer; the access maintainer coordination |

GitLab responsibilities follow team assignments. the access maintainer could access the dedicated runner creation form at the recorded time. Members with actual administrative permissions configure runners and branch protection; collaboration roles do not establish platform privileges.

### Suggested project structure

Group directories by business module. Start with the overview, then module responsibilities.

#### Project overview

```text
.
├── backend/
│   ├── app/
│   │   ├── main.py                 # Application entry and route assembly
│   │   ├── core/                   # Configuration, errors, shared dependencies
│   │   ├── db/                     # Base and request-scoped Session
│   │   ├── security/               # Principal and capability policies
│   │   └── modules/
│   │       ├── auth/               # Login and sessions
│   │       ├── accounts/           # Accounts and administrator controls
│   │       ├── cases/              # Payment Cases and workspace queries
│   │       ├── audit/              # Audit events
│   │       └── calculations/       # Rules and calculation results
│   ├── alembic/
│   │   ├── env.py                  # Migration environment
│   │   └── versions/               # Reviewed migration revisions
│   ├── alembic.ini
│   ├── pyproject.toml
│   ├── uv.lock
│   └── Dockerfile
├── deploy/
│   ├── compose.dev.yaml             # Local container development
│   ├── compose.tailscale.yaml       # Private network node
│   ├── compose.app.yaml             # web, api, db
│   └── tailscale-config/
│       └── serve.json               # HTTPS configuration after node registration
├── docs/
│   └── backend-guide.md
└── .gitlab-ci.yml
```

This is the suggested backend/deployment structure. Team access boundaries are described under Docker project environment and deployment topology.

#### Business module template

For `cases`, separate request, business, and data responsibilities:

```text
cases/
├── router.py      # HTTP routes, status codes, dependency injection
├── schemas.py     # Pydantic request/response models
├── service.py     # Business rules, idempotency, transactions
├── queries.py     # Queries within authorized scope
└── models.py      # SQLAlchemy mappings and constraints
```

Call direction: `router → service → queries / models`. Keep pure calculations in `calculations`; the `audit` interface participates in business transactions.

#### Authentication module

Separate interfaces from implementations to preserve upgrade points:

```text
auth/
├── router.py
├── schemas.py
├── service.py
├── models.py
├── ports.py                         # Authentication and session-store interfaces
└── adapters/
    ├── cookie_credentials.py        # HTTP Cookie access
    ├── opaque_session_authenticator.py
    └── postgres_session_store.py    # PostgreSQL session storage
```

#### Shared directories

| Directory | Files | Boundary |
| --- | --- | --- |
| `core/` | `config.py`, `errors.py`, `dependencies.py` | Configuration, common errors, request dependencies; business rules remain in modules |
| `db/` | `base.py`, `session.py` | Base, Engine, Session factory; services or Unit of Work own commits |
| `security/` | `principal.py`, `policies.py` | Identity/capability checks; business modules do not parse cookies or sessions |

### Shared conventions

Every MR requires at least one non-author reviewer. Invite affected owners for public API, model, authentication, or transaction changes. Keep business logic within its module and core limited to shared configuration/errors/dependencies. Pure calculations are independent of FastAPI, ORM, and authentication.

## API contracts and frontend integration

The frontend uses relative /api paths on the same HTTPS origin. Implemented Pydantic models, route declarations, and generated OpenAPI form the shared contract. The following are the designed interfaces:

| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| GET | `/health/live` | `none` | Process liveness |
| GET | `/health/ready` | `none` | Database/migration readiness |
| POST | `/api/auth/login` | `none` | Create independent session |
| POST | `/api/auth/logout` | `session` | Revoke current session |
| GET | `/api/me` | `session` | Current identity/capabilities |
| POST | `/api/cases` | `operations` | Create Case |
| GET | `/api/cases` | `operations` | Filter Cases |
| GET | `/api/cases/summary` | `operations` | Team counts, stage distribution, blocked counts |
| GET | `/api/cases/{case_id}` | `operations` | Case details |
| PATCH | `/api/cases/{case_id}` | `operations` | Versioned update |
| GET | `/api/cases/{case_id}/history` | `operations` | Retained audit history |
| POST | `/api/cases/{case_id}/blockers` | `operations` | Add blocker |
| PATCH | `/api/cases/{case_id}/blockers/{blocker_id}` | `operations` | Update/resolve blocker |
| GET | `/api/calculation-rules` | `operations` | Preset rule versions |
| POST | `/api/cases/{case_id}/calculations` | `operations` | New calculation version |
| GET | `/api/cases/{case_id}/calculations` | `operations` | Calculation history |
| GET | `/api/accounts` | `account_admin` | Account status list |
| PATCH | `/api/accounts/{account_id}/status` | `account_admin` | Deactivate/reactivate |

Authorize `operations` and `account_admin` separately.

### Inputs and errors

Case creation requires subject and description. business_reference, hours, rate, work dates, and payment cycle may be null and completed through versioned updates. Creation takes Idempotency-Key; updates take expected_version. Reject fields outside the allowlist.

Amounts are decimal strings; timestamps are timezone-aware UTC ISO 8601. Return 401 for missing/invalid sessions, 403 for missing capability, 404 for inaccessible other-team Cases, 422 for field errors, and 409 with CASE_VERSION_CONFLICT for version conflicts. Include request_id in errors.

## Data model and transactions

| Table | Purpose | Required constraints |
| --- | --- | --- |
| `operations_teams` | Shared Operations scope | Server-selected team scope |
| `users` | Identity/status | Unique username, password hash, account version |
| `user_capabilities` | Independent capabilities | Unique user_id/capability pair |
| `auth_sessions` | Independently revocable sessions | Token digest, activity, expiry/revocation times |
| `cases` | Payment obligation/progress | Unique Payment ID, version, server identity fields |
| `idempotency_keys` | Duplicate protection | Unique user/operation/submission ID |
| `case_blockers` | Stage-independent blockers | Resolution does not advance stage automatically |
| `audit_events` | Case/account history | Append-only application role; actor/reason retained |
| `calculation_rule_versions` | Preset EA versions | Results reference fixed rules; applicability dates |
| `calculation_results` | Explainable history | Unique Case/result version; snapshots retained |

### One write, one transaction

Use one SQLAlchemy Session per request. Services or explicit Unit of Work commit/roll back; data access may flush. Commit before a success response. Dependency cleanup only handles uncommitted transactions and closes the Session. Authentication reads may already have started a transaction; continue it rather than unconditionally beginning another. [2](https://docs.sqlalchemy.org/en/20/orm/session_basics.html)

- Create: authorize → validate → claim idempotency key → create Case/server fields → append audit → commit once. Same key/content returns the original Case; changed content conflicts.
- Update: atomically check expected_version within authorized scope → write/increment → audit → commit once. Preserve saved values on conflict; frontend retains the draft and requests confirmation of current contents.
- Deactivate: serialize last-active-admin check → deactivate → revoke all sessions → audit → commit once. Reactivation requires new login.

### Money and calculations

Use Decimal and PostgreSQL NUMERIC, parsing from strings. EA-5 uses ROUND_HALF_UP: round hours × agreed rate and hours × EA rate separately to cents, then subtract. Store snapshots of inputs, rule, formula, rounding, validation state, actor, and time. Check source Case version; calculation itself does not increment it.

Missing inputs remain null. Cross-period rules or rule conflicts require review; missing/invalid inputs are invalid; zero/negative differences require review. Explicit recalculation creates a new version; retain old results and prohibit database update/deletion. Rule date boundaries are inclusive, rates use four decimals, amounts two. Do not invent official Demo EA rates in code; provision separately after confirmation.

## Authentication, authorization, and upgrade boundaries

Version one uses random tokens in HttpOnly cookies and stores only their digests. On authentication, modules receive an immutable Principal containing only user_id, operations_team_id, and capabilities. [3](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)

| Component | Responsibility | Contract |
| --- | --- | --- |
| HTTP adapter | Cookies, CSRF, allowed Origin | Extract credentials; set/clear response cookies |
| `Authenticator` | Session/current account validation | authenticate → Principal |
| Session service | Creation/activity/expiry/revocation | Revoke one session or all user sessions |
| `SessionStore` | Persistence | Initially PostgreSQL; participates in caller transaction |
| `accounts` | Active state/team/capabilities | Current account access snapshot |
| Authorization policy | Capabilities/team scope | Principal plus required capability |

### Browser and session behavior

- Deploy over HTTPS with __Host- cookie names, Secure, HttpOnly, Path=/, SameSite=Lax. Local HTTP uses a separate cookie name and explicit configuration.
- Login sets a separate readable CSRF cookie. Frontend writes send X-CSRF-Token; server validates binding to the current session and checks Origin. Login itself enforces same-origin policy.
- Multiple sessions per account are allowed. Server-enforced idle timeout is 30 minutes and absolute timeout eight hours. Background polling does not extend idle expiry.
- Logout revokes only the current session; tabs sharing its cookie log out together. Deactivation revokes all sessions; every protected request checks current active status.
- Operations colleagues share team access; owner identifies responsibility. account_admin does not imply operations. Create individual integration accounts as needed, defaulting to operations; grant administrator capability explicitly and initially retain at least two active administrators.

### Preserve business modules during upgrades

JWT replaces credential verification/issuance and requires revocation, session tracking, and relevant client changes. OIDC adds callbacks and external identity mapping. Both continue returning Principal and preserve account status, capabilities, and session rules.

Async database migration must cover the full call chain while retaining API/data/transaction semantics. Redis SessionStore migration requires a separate consistency design for account deactivation/revocation. Concurrent deactivation and business writes require transactional locks or rechecks so no business write commits after deactivation wins.

## Docker project environment and deployment topology

Team members develop in project Docker containers and use the project's Tailscale HTTPS entry for shared Demo. The application performs its own authentication/authorization. Deployment administrators maintain the host.

Team browser → Tailscale private network → donut-demo HTTPS → web → FastAPI → PostgreSQL

| Item | Configuration/record | Progress at recorded baseline |
| --- | --- | --- |
| Project node | donut-demo; tag:donut-demo | Container recorded 4 October; registration pending |
| Entry point | Project-node HTTPS URL | Supply after registration |
| Application/database | web, api, db | Not yet deployed |
| GitLab CI/CD | MR checks, isolated T14s verification, automatic deployment | Protected main deploys after verification; verify pipeline, deployment record, HTTPS revision |
| Team operations | Local project Compose and controlled CI/CD jobs | Limited to project containers |
| Host maintenance | Deployment administrator | No host privileges for team members |

Node records date to 4 October 2026; CD code was updated 10 October. Confirm node login, HTTPS routing, and team policy before launch. Actual GitLab settings determine privileges.

### Team access boundaries

Members develop through local Compose and use shared containers through the application and authorized project CI/CD jobs. Only deployment administrators manage host login, sudo, Docker daemon, and global containers; members do not receive the host Docker socket.

### Networks and resources

tailscale/web share edge; web/api share application network; api/db share database network. web/api/db publish no host ports. Preserve existing userspace mode, state volume, disabled route acceptance, and Funnel settings. [4](https://tailscale.com/docs/features/containers/docker/docker-params)

Suggested initial memory budgets: Tailscale 256 MiB, web 128 MiB, API 1 GiB, PostgreSQL 1 GiB. Observe OOM, available memory, and responses before adjustment. Prefer CI runners for builds/MR checks. Administrators configure project CPU, memory, network scope, and preserve database/Tailscale volumes; change resources through project deployment configuration.

## Register the project Tailscale node

### Inspect existing configuration

Deployment administrators run this section from the project Compose directory, retaining pinned images in .env.tailscale. The authentication key may be empty for initial interactive registration.

```bash
cd deploy
docker compose --env-file .env.tailscale \
  -f compose.tailscale.yaml ps
docker compose --env-file .env.tailscale \
  -f compose.tailscale.yaml exec tailscale tailscale status
```

### Configure project access

Confirm the tailnet in Tailscale administration and configure member groups/tag ownership. Merge this fragment into existing policy, replacing member placeholders with actual tailnet identities. [5](https://tailscale.com/docs/features/access-control/grants)

```json
{
  "groups": {
    "group:donut-dev": ["MEMBER_LOGIN_1", "MEMBER_LOGIN_2"]
  },
  "tagOwners": {
    "tag:donut-demo": ["autogroup:admin"]
  },
  "grants": [
    {
      "src": ["group:donut-dev"],
      "dst": ["tag:donut-demo"],
      "ip": ["tcp:443"]
    }
  ]
}
```

Tailscale allow rules combine. Check whether existing ACLs/grants already broadly permit node access; adding this tag/rule does not narrow existing grants. Preserve other services' permissions and check intended allowed/denied identities in the policy editor.

### Complete registration

```bash
docker compose --env-file .env.tailscale \
  -f compose.tailscale.yaml exec tailscale \
  tailscale up --hostname=donut-demo \
    --advertise-tags=tag:donut-demo \
    --accept-routes=false --accept-dns=false
```

Open the command's registration URL and complete login/device approval with a tailnet administrator identity. Read status again, confirm running node/effective tag, and record actual DNS/private address. Preserve tailscale-state; normal releases reuse node identity.

## HTTPS entry and application deployment

### Establish one HTTPS entry point

After registration, enable tailnet HTTPS and use the actual MagicDNS name. The CD branch gateway is web, on the same edge network, listening internally on 8080. Serve template: [4](https://tailscale.com/docs/features/containers/docker/docker-params) [6](https://tailscale.com/docs/features/tailscale-serve)

```json
{
  "TCP": {"443": {"HTTPS": true}},
  "Web": {
    "NODE_FQDN:443": {
      "Handlers": {
        "/": {"Proxy": "http://web:8080"}
      }
    }
  },
  "AllowFunnel": {}
}
```

Replace NODE_FQDN with the actual node name, save as tailscale-config/serve.json, and set DONUT_TS_SERVE_CONFIG=/config/serve.json. Confirm activation using tailscale serve status.

web serves the real static frontend/SPA, proxies /api unchanged to api:8000 while preserving cookie/CSRF headers, and provides /health/ and /__version. API uses a separate non-owner database identity with only SELECT/INSERT on audit tables. A one-off maintenance container migrates using owner credentials.

### Initial deployment sequence

- Obtain repository images/Compose and configure environment, database credentials, allowed Origin, cookies. Inject secrets via protected host files or protected CI variables.
- Start persistent PostgreSQL, apply reviewed Alembic migrations under a separate identity, and idempotently initialize Demo rules and at least two administrators without overwriting records.
- Start api/web, check internal database connectivity/readiness, then enable HTTPS. Record commit, image digest, migration version, node URL.
- From a member's device, verify login/create/refresh-read. Check sessions, authorization, idempotency, conflicts, history, and calculations against agreed ACs.

### Common runtime commands

```bash
docker compose --env-file .env.tailscale \
  -f compose.tailscale.yaml exec tailscale tailscale serve status
```

Application Compose is supplied on the CD branch and managed separately from Tailscale Compose. Release scripts inject verified image content IDs, private database configuration, and actual HTTPS origin; do not pass an old .env directly to application Compose. See [T14s CD](t14s-cd.md) for start/stop, verification, rollback.

## Local development and GitLab CI/CD

### Member workflow

Take an existing Jira task, confirm interfaces/data/dependencies, then branch. Each MR states Jira key, changes, API/migration impact, and actual checks. Affected members review shared designs; coordinate Jira and ACs before requirement changes.

Use project Compose, separate local databases, and individual integration accounts. Install dependencies from uv.lock inside images. The backbone must complete deploy/compose.dev.yaml with standard api/web/db names; the following is the startup convention after that template exists. [7](https://docs.astral.sh/uv/guides/projects/)

```bash
docker compose -f deploy/compose.dev.yaml up -d db
docker compose -f deploy/compose.dev.yaml run --rm api \
  uv run alembic upgrade head
docker compose -f deploy/compose.dev.yaml run --rm api \
  uv run python -m app.modules.calculations.seed_demo_rules
docker compose -f deploy/compose.dev.yaml up --build api web
```

The optional seed command inserts one explicitly synthetic EA rule for local demonstrations. It is development-only, idempotent, and never updates an existing rule. It is not a customer-confirmed rate and must not run against shared Demo or production databases.

The authentication branch supplies Ruff, Pyright, pytest, Alembic, and GitLab checks. CD adds `delivery-checks`, `cd-validate-t14s`, `deploy-demo`. Images are cached on T14s without requiring university Container Registry; checksums/results are GitLab artifacts. PostgreSQL tests use temporary schemas. Actual jobs/HTTPS revision establish shared deployment.

### Pipeline sequence

| Trigger | Stage | Artifact/constraint |
| --- | --- | --- |
| Merge Request | Format/lint/types/tests/build | Temporary CI database; export actual OpenAPI |
| Protected default branch automatic verification | T14s builds images/temporary stack after ordinary main checks | Fixed image IDs, archive verification, temporary-data cleanup |
| Automatic deployment after same-version verification | Migration/deployment | Same images, serialized releases, failure fails pipeline |
| After deployment | Readiness/integration | Record URL, version, migration, results |

Verification/deployment use when: on_success, protected-default-branch rules, environment, and resource_group. MRs/nightly schedules do not run T14s jobs. T14s runner must be Protected, Locked, and reject untagged jobs; MRs use university runners. See [T14s CD](t14s-cd.md) for registration/admin enablement. [8](https://docs.gitlab.com/ci/environments/deployments/) [9](https://docs.gitlab.com/ci/variables/)

### Controlled project deployment

Members deploy through authorized project CI/CD jobs. Administrators configure runner/credentials; team documents expose job entry, target environment, results only. Restrict scripts, variables, and runners to protected release paths. Host-Docker-capable runners are administrator-controlled and run only trusted deployment jobs; MRs use separate runners.

### Release and recovery

Back up the database and record migration version before pulling built images, migrating, and restarting. Retain the previous image. Check database compatibility before application rollback; restore databases under the backup plan. Normal releases preserve database, audit history, and Tailscale volumes.

## Integration checklist and next steps

Record actual results against existing Jira ACs. Coordinate backend/frontend/deployment using:

| Flow | Expected checks | Collaboration |
| --- | --- | --- |
| Login/shared access | Individual identity, same-team access, denial, expiry | the access maintainer/frontend |
| Case creation | Later detail entry, unique Payment ID, duplicate-safe retry | the case maintainer/the interface developer |
| Workspace | Consistent lists/filters/counts; loading/empty/error states | the case maintainer/the rules maintainer/the workflow developer |
| Updates/history | Draft retained on conflict, atomic audit, preserved old events | the case maintainer/the access maintainer/the workflow developer |
| Calculations | Read-only rules, consistent amounts, review required, old results | the rules maintainer/frontend |
| Account deactivation | Reason, last-admin protection, all-session revocation, new login | the access maintainer/the integration maintainer/frontend |
| Private deployment | Authorized HTTPS, outsiders denied, data/node survive restart | the integration maintainer/the access maintainer |

### Inputs needed before implementation

| Open item | Next step | Owner/collaboration |
| --- | --- | --- |
| GitLab structure/permissions | Dependencies, default branch, runner, registry, MR rules | the interface developer/backend/deployment |
| Workflow stages/update rules | Extract/confirm storyboard; align API enums | the case maintainer/frontend |
| Calculation rules/bounds | Demo rates, date boundaries, precision, maxima | the rules maintainer/the case maintainer |
| Tailscale registration/policy | Approve node, groups, tag, access | the access maintainer/the integration maintainer |
| Deployment entry | Controlled jobs/member permissions | Deployment administrator/the interface developer |
| Optional Demo reset | Decide separately whether to offer manual reset; preserve data on ordinary releases | Later decision |

### Recorded implementation priorities

First register donut-demo and project access while building minimum backbone, migrations, and login. Connect login/create/refresh-read, then parallelize update audits, calculations, workspace, and account controls. Include CI from the first MR.

## Project materials and official references

The repository maintains API contracts, migrations, authentication boundaries, Compose, and release workflows. Members use backend/deploy/docs files; administrators configure runtime credentials.

### Official references

1. [FastAPI modules and APIRouter](https://fastapi.tiangolo.com/tutorial/bigger-applications/)
2. [SQLAlchemy Sessions and transactions](https://docs.sqlalchemy.org/en/20/orm/session_basics.html)
3. [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)
4. [Tailscale Docker parameters](https://tailscale.com/docs/features/containers/docker/docker-params)
5. [Tailscale grants and access policies](https://tailscale.com/docs/features/access-control/grants)
6. [Tailscale Serve and private HTTPS](https://tailscale.com/docs/features/tailscale-serve)
7. [uv projects and lockfiles](https://docs.astral.sh/uv/guides/projects/)
8. [GitLab deployments](https://docs.gitlab.com/ci/environments/deployments/)
9. [GitLab CI/CD variables](https://docs.gitlab.com/ci/variables/)

References checked: 7 October 2026.
