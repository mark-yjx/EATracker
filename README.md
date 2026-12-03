# EA Tracker

[简体中文](README.zh-CN.md)

EA Tracker helps operations and payroll teams track teaching supplements owed above an enterprise agreement (EA) rate. Staff can open a case, calculate the supplement, review source documents, compare expected and actual payments, and follow a discrepancy back to the rows that explain it. Reviewers approve or return exceptions, and each change has an audit trail.

![Cases and follow-ups in EA Tracker with synthetic payment records](docs/installation-images/01-workspace.png)

## Run the application

Install Docker with Compose. On Windows, use Linux containers and Git Bash. Run these commands from the repository root.

```bash
bash scripts/runtime.sh init
bash scripts/runtime.sh up
```

Open [EA Tracker](http://127.0.0.1:5173). The [API readiness check](http://127.0.0.1:8000/health/ready) returns `{"status":"ok"}` once the database migrations are complete. Create a local account and seed eight synthetic cases:

```bash
bash scripts/runtime.sh account --username demo-ops \
  --display-name "Demo Operations" --team demo-operations --capability operations
bash scripts/runtime.sh demo-rule
bash scripts/runtime.sh demo-data demo-ops
```

The account command prompts for a password. Sign in with that username and password. The seed is repeatable and preserves existing cases. `bash scripts/runtime.sh down` stops the application and keeps the local database.

## Try a payment comparison

Sign in, open **Upload & compare → Compare files**, ([open locally](http://127.0.0.1:5173/?view=imports&source=compare)), and select the [expected workbook](frontend/e2e/fixtures/file-comparison/expected-payments.xlsx) and [actual payroll PDF](frontend/e2e/fixtures/file-comparison/actual-payments.pdf). Set the actual file to **Individual payment**, review both files, and compare. For P-2 the workbook shows AUD 100.00 and the PDF shows AUD 95.00. The result identifies the AUD 5.00 shortfall and lets you export the evidence. See the [illustrated installation manual](docs/installation-manual.md) for the steps and reviewer account.

## Inside the repository

| Area | Implementation |
| --- | --- |
| Casework and reporting | [React / TypeScript workspace](frontend/src/cases), [case API](docs/cases-api.md), [audit history](docs/audit-api.md) |
| File intake and comparison | [File review screens](frontend/src/imports), [comparison service](backend/app/modules/file_comparison), [templates and examples](docs/case-import) |
| Calculations and reconciliation | [Calculation rules](docs/calculations-api.md), [allocation and review API](docs/phase3/reconciliation-api.md), [batch workspace](frontend/src/reconciliation) |
| Accounts and roles | [Authentication](docs/auth-api.md), [account administration](docs/accounts-api.md), [review policy](docs/review-policy-api.md) |
| Architecture and deployment | [Editable system diagrams](docs/system-design.drawio), [Compose services](deploy), [runtime scripts](scripts), [CI workflow](.github/workflows/ci.yml) |
| Verification | [Functional checks](docs/functional-acceptance.md), [backend tests](backend/tests), [browser journeys](frontend/e2e) |

The default installation runs React with Vite, FastAPI with SQLAlchemy, and PostgreSQL 17. The API serves interactive documentation at [localhost:8000/docs](http://127.0.0.1:8000/docs). Optional components support forwarded email intake and S3-compatible audit checkpoints. Payroll staff use their own payment system to transfer funds.
