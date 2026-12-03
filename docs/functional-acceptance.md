# Functional acceptance

Use the synthetic fixtures and checks below to verify the payment workflow.

| Implemented function | Story IDs | Acceptance check and expected outcome |
| --- | --- | --- |
| 01 Central case and Payment ID | S02 | Create two obligations under one reference. Each gets its own Payment ID and initial owner. |
| 02 Manual entry and expected-data import | S02, S09 | A CSV and its equivalent workbook produce the same preview. Confirmation creates only ready rows and records their origin. |
| 03 Document extraction and staff validation | S11 | Extract candidate values and source locations from email or PDF. Edit a suggestion and confirm selected values before a Case is created. Scanned pages can require manual entry. |
| 04 Above EA calculation | S05 | A saved calculation explains its input rates and amounts. Recalculation appends a result while preserving the earlier snapshot. |
| 05 Versioned rates and rules | S12 | A supervisor manages effective-dated revisions. Publication rejects overlapping active periods. |
| 06 Lifecycle and external outcomes | S03, S04 | Colleagues see the same work queue. A recorded external outcome keeps its owner and can leave the stage unchanged. |
| 07 Ownership, blockers and pay cycle | S03, S07 | Transfer records the previous and new owners and reason. Adding a blocker keeps the stage. Calendar changes are versioned and team-scoped. |
| 08 Comments and corrections | S08 | A posted note shows its author and time. Corrections retain the previous version. A colleague cannot edit the author’s note. |
| 09 Actual payment import and reconciliation | S13, S14 | Imported actuals keep their source and precision. A clean batch closes eligible Cases once. Repeating confirmation preserves a single ledger effect. |
| 10 Exception review | S14 | A one-cent variance stays open. A review records its decision without rewriting amounts. Ambiguous input rows remain visible. |
| 11 In-app overdue reminders | S15 | A sourced action deadline produces a Sydney-local due state. Completing the action clears the indication without advancing the Case. |
| 12 Access and account controls | S01, S06 | Validated sign-in establishes the user identity. An account administrator gains no implicit operations access. Disabling and re-enabling an account requires a fresh login. |
| 13 Audit history and protected documents | S04, S10 | A business change and its audit entry roll back together. Uploaded documents are team-scoped. PDF previews are authorised page images. |
| 14 Workflow metrics and conditional summary | S17, S16 conditional | Live Reports shows scoped queue counts and links back to filtered Cases. Team results require supervisor access. The separate manager-only summary is a fixed-data design preview. |
| 15 Guidance and handover | S18 | Follow the installation manual from a clean archive through sign-in, eight synthetic Cases, a source-file comparison and restart. The result verifies the operator guide. |

## Reproduce the checks

From the backend directory, install the locked development dependencies. The selection below uses the same API and domain tests as the CI suite. Each entry in the selection is a pytest node ID, in table order.

```bash
uv sync --locked
uv run --locked pytest -q @tests/proposal-acceptance.txt --junitxml=proposal-acceptance.xml
```

Rows 1–14 have 34 named test functions. Pytest reports each parameter case separately. The scheduled CI PostgreSQL checks additionally exercise simultaneous writes, including competing allocations. Enabling the installed reminder controls exposes deadline risks in the application. External payroll feeds, institution-wide reporting and measured staff time savings require separate evidence.

For row 15, follow sections 2–4 of the [installation manual](installation-manual.md) after extracting the published ZIP. Record the release digest, readiness response, repeated seed count, payment difference and post-restart Case ID.
