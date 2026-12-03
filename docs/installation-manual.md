# EA Tracker installation manual

**EA Tracker 1.0.2**

Use this runbook to install EA Tracker, sign in under two different roles and verify an end-to-end comparison against a known result. Success means that the database passes its migration check, a case survives a page reload, and a reviewed Excel/PDF comparison reports the expected shortfall. The exercises use synthetic records and local accounts. University credentials and live payroll or cloud services are unnecessary.

## 1. Prepare the computer and open the source folder

| Host | Required local tools | Shell and checks |
| --- | --- | --- |
| macOS | Docker Desktop and a modern browser | Start Docker Desktop, then open Terminal in the extracted project folder. The launch commands explicitly invoke Bash. |
| Linux | A running Docker Engine with the Docker Compose plugin, or Docker Desktop, and a modern browser | Open Bash in the extracted project folder. The current account must be able to run `docker info`. |
| Windows | Docker Desktop with the **WSL 2 engine and Linux containers**, Git for Windows and a modern browser | Open **Git Bash** in the extracted project folder. A PowerShell prompt uses different line-continuation syntax. In Git Bash, `docker info --format '{{.OSType}}'` should return `linux`. |

**Host verification.** EA Tracker’s web, API and database services all run in Linux containers. The documented Windows setup uses the WSL 2 Linux backend to run the same Compose services and image definitions. The release verification plan therefore covers native Linux and Docker Desktop on macOS. Windows-specific installation, file sharing and Git Bash behaviour were not independently tested. See [Docker Desktop for Windows](https://docs.docker.com/desktop/setup/install/windows-install/) and [the WSL 2 backend](https://docs.docker.com/desktop/features/wsl/).

All commands below run from the extracted project root,. The root contains `scripts/runtime.sh`, `deploy/`, `backend/` and `frontend/`. Some archive utilities create an extra parent folder.

Allow internet access for the first build to download the container images and locked dependencies. Docker supplies Python, Node.js and PostgreSQL. Check your starting point and installation:

```bash
ls scripts/runtime.sh deploy/.env.example
docker info
docker compose version
```

Both files should be listed. `docker info` should report a running server, and the last command should print a Compose version.

## 2. Start the application

```bash
bash scripts/runtime.sh init
bash scripts/runtime.sh config
bash scripts/runtime.sh up
bash scripts/runtime.sh status
```

`init` creates `deploy/.env` from `deploy/.env.example` and preserves an existing file. `config` checks the two Compose files. `up` starts the database, builds the API, runs its Alembic migrations, then starts the API and the frontend. On the first run the web container still needs to install its dependencies after it starts.

| Default local setting | Purpose |
| --- | --- |
| `DONUT_WEB_PORT=5173` | Open **http://127.0.0.1:5173** in a browser. The **Sign in** screen should appear. |
| `DONUT_API_PORT=8000` | Open **http://127.0.0.1:8000/health/ready**. HTTP 200 indicates that the API can reach the migrated database. API documentation is at `/docs` on the same port. |
| `DONUT_DB_PORT=55432` | Host-side PostgreSQL port. The application containers use their own internal address. |
| `DONUT_DB_PASSWORD` | The local-only database value is supplied in the template. To choose another, set it in `deploy/.env` **before the first startup**. Use letters, digits, dots, underscores or hyphens. Application sign-in uses the accounts below. |

To check readiness from the shell at the default port, run:

```bash
curl --fail --silent --show-error http://127.0.0.1:8000/health/ready
```

Expected response: `{"status":"ok"}`. This verifies the database connection and compares the installed migration with the application’s expected revision.

**Request path.** The browser reaches React through the Vite web container. Vite forwards relative `/api` requests to FastAPI at `api:8000`. The API uses PostgreSQL at `db:5432`. The host ports in the table are only for access from the host computer. `scripts/runtime.sh` combines `deploy/compose.dev.yaml` and `deploy/compose.integration.yaml` under one project name, `donut-integration`. All published ports bind to the loopback address.

**Runtime versions.** The source selects the PostgreSQL 17 image, Python 3.12 for the API, Node 22 for the frontend and pnpm 10.34.3. Python and JavaScript dependencies are installed from the committed lockfiles. The local template works unchanged with free ports.

## 3. Create two sign-ins and seed the cases

Run these commands once. The account tool prompts for a password and confirmation on each account. Choose a local password of at least 12 characters for each. Password input is hidden. Keep each backslash at the end of its line when copying into Bash.

```bash
bash scripts/runtime.sh account --username demo-ops \
  --display-name "Demo Operations" --team demo-operations \
  --capability operations

bash scripts/runtime.sh account --username demo-review \
  --display-name "Demo Reviewer" --team demo-operations \
  --capability operations --capability case_supervisor

bash scripts/runtime.sh demo-rule
bash scripts/runtime.sh demo-data demo-ops
```

The first account handles cases. The second is a different person in the same Operations team and can perform independent case review. The demo rule and eight synthetic cases make the workspace usable immediately. Repeating the seed for the same account preserves the existing eight. An existing username produces an error and leaves the account unchanged. On a restart, reuse the existing usernames and passwords.

## 4. Verify the installed release

### Open a case

Sign in as `demo-ops` at **http://127.0.0.1:5173**. **Cases & follow-ups** should open. Select a case title and note its stage and Payment ID. Reload the page. The same case and identifier should still be visible. To try the second role, sign out or use a separate private browser window and sign in as `demo-review`. Both accounts belong to `demo-operations`, so the reviewer can open the same case.

![Authenticated Cases and follow-ups workspace showing synthetic cases with stages and attention reasons.](installation-images/01-workspace.png)

### Compare a known Excel file with the payroll PDF

Open [Compare files](http://127.0.0.1:5173/?view=imports&source=compare) while signed in. If the web port changed, substitute that port. Both sample files are in `frontend/e2e/fixtures/file-comparison/` in your extracted source:

| Panel | File | What to check |
| --- | --- | --- |
| Expected file | `expected-payments.xlsx` | Inspect the proposed field mapping and the source rows in the workbook. |
| Actual file | `actual-payments.pdf` | Inspect the extracted table. Set **Amounts in this file** to **Individual payment**. |

Mark the review checkbox in both panels, then select **Compare reviewed files**. The choice of individual payment tells the system that each included actual amount represents a single payment.

![Expected and actual source-review panels with the Excel workbook and payroll PDF selected.](installation-images/02-file-review.png)

For reference P-2, expected workbook row 3 contains AUD 100.00 and actual PDF page 1, line 3 contains AUD 95.00. The result should include **“Actual is 5.00 AUD less than expected.”** The two supplied files yield one match, one difference, three ambiguous results, one missing actual and one unexpected actual. A row with a repeated identifier remains open for review. File comparison displays findings. Recording a payment or closing a case requires a separate action.

![Comparison results show the AUD 5.00 shortfall, with the source rows available for inspection.](installation-images/03-comparison.png)

## 5. Run engineering checks

For a focused UI regression, run the first command while the local stack is up. To collect frontend coverage and the JUnit report for the full suite, use the second. Both run inside the existing frontend container:

```bash
bash scripts/runtime.sh compose exec -T frontend pnpm exec vitest run src/imports/FileComparisonPage.test.tsx
bash scripts/runtime.sh compose exec -T frontend pnpm test:ci
```

The full run writes `frontend/test-results.xml` and `frontend/coverage/`. For a short backend calculation check, use a separate development shell with uv and Python 3.12 or 3.13. From the **project root**:

```bash
(cd backend && uv sync --locked && uv run pytest -q tests/test_calculations_domain.py)
```

The parentheses keep the terminal in the project root after the command. The backend application image is a runtime image. Run source tests from the checkout. For PostgreSQL regression checks and isolated browser journeys, follow [Testing and CI/CD](testing-and-ci-cd-guide.md). GitLab publishes the backend coverage artifact as `backend/coverage.xml`. Match test and coverage results to the release’s exact commit and distinguish any skipped jobs.

| Quality check | What to inspect |
| --- | --- |
| Calculation and matching | Decimal boundary cases, unmatched rows, conflicting codes and duplicate identifiers. |
| State consistency | A stale Case version is rejected; replaying an allocation operation preserves the first receipt. PostgreSQL tests cover concurrent writers. |
| Access and UI recovery | Account capability and team scope, independent review, error feedback, retained drafts and mobile layouts. |
| Deployment | API readiness checks the schema revision; the fresh-install exercise covers both signed-in roles and persistence after restart. |

### Locate the implementation and test inputs

| Directory | Use during assessment |
| --- | --- |
| `scripts/` and `deploy/` | The runtime helper and Compose files used by the commands above. |
| `backend/app/` and `backend/alembic/versions/` | FastAPI business services and database migrations. Backend checks are in `backend/tests/`. |
| `frontend/src/` and `frontend/e2e/` | React application, component tests, browser journeys and the supplied file-comparison fixtures. |
| `docs/` | Installation source, guide illustrations, sample requests and technical contracts. The root README contains the detailed repository map. |

## 6. Stop, restart or diagnose

```bash
bash scripts/runtime.sh down
bash scripts/runtime.sh up
```

Use `down` when finished. It removes the running containers and retains the database volume. Use `up` the next time and sign in with your existing local account. If you change the sources, `up` also rebuilds the API and reapplies outstanding migrations to that local database.

| Symptom | What to do |
| --- | --- |
| Docker cannot connect | Start the Docker engine. On Windows check Linux container mode. Wait until `docker info` reports the server, then rerun `up`. |
| A port is already in use | Edit the affected port in `deploy/.env`, rerun `up`, and use the new port in the browser or readiness URL. |
| Sign-in page is not available yet | Run `bash scripts/runtime.sh compose logs --tail 80 frontend`. Wait for Vite to report ready. If dependency downloads failed, restore network access and rerun `up`. |
| API readiness returns 503 | Run `bash scripts/runtime.sh compose logs --tail 80 db api`. Check database startup and the migration output, correct the reported error, then rerun `up`. Changing the database password in the file cannot update an existing volume. |
| Compare stays disabled | Review the selected source on each side and tick both confirmation boxes. Changes to a mapping or file require review again. A scan with no embedded text must be transcribed or replaced with a verified source. |
| Login is rejected | Use the application username and password you created, and open the exact local URL above (adjusted if you changed the port). To test another role, use the corresponding separately provisioned account. |

**Unsaved review.** To check the warning, interact with the comparison page, load the supplied workbook and wait for its preview. Reload the tab. Choosing to stay preserves the review. Confirming reload discards this tab’s unsaved work. Export review details first to retain a completed comparison.
