# Allocation and intake foundations

Package 01 supplies executable backend foundations for the [six assigned packages](work-allocation.md). Payment HTTP workflows and financial policy belong to 02, Case lifecycle and actual-payment intake to 03, and the user interfaces to 04/05. These boundaries do not remove any requirement from the complete delivery.

## Allocation storage and transactions

`backend/app/modules/allocations/` provides seven append-only tables under migration `0026_allocation_foundations`, following `0025_review_policy`:

| Table | Meaning |
|---|---|
| `allocation_draft_revisions` | Private, persistent versions of a user's unfinished form and server-recorded material editors |
| `allocation_proposals` | Fixed submitted source/version/currency/reason and affected-Case scope |
| `allocation_proposal_lines` | Complete proposed allocations, with attribution and exact integer cents |
| `allocation_proposal_events` | Submitted, applied, returned, rejected, withdrawn or outdated decisions |
| `allocation_ledger_entries` | Effective allocation versions; only these consume a payment's balance |
| `allocation_operations` | Durable operation identities and results for recovery after a lost response |
| `allocation_protections` | Permanent records that an approved/completed conclusion used an allocation |

The models and migration reject updates/deletions of retained history. PostgreSQL also rejects truncation. Apply the updated `backend/sql/payment-writer-grants.sql` through the existing runtime provisioning after migration; the runtime receives SELECT/INSERT only on these tables, just as it does on original payment evidence. Run the existing permissions preflight against the actual non-owner runtime connection before deployment.

The store functions **never commit**. The authenticated business service must commit the ledger, corresponding Case effects and audit in one transaction, or roll back all effects on error. A proposal is a complete snapshot for one actual payment. Its changed-Case set permits independent pending proposals for different allocations on that payment; pending proposals reserve no balance. Once one is applied, other proposals based on the old snapshot require an update.

| Entry point in `store.py` | Caller contract |
|---|---|
| `read_snapshot` | Return the current effective version, source semantic token, lines, allocated amount and remaining balance |
| `save_draft_in_transaction` / `read_draft` | Save/recover a private draft using draft ID, expected draft version and stable operation ID; `DraftPayload` permits unfinished input |
| `submit_proposal_in_transaction` | Validate the selected draft revision as `DraftContent`, check current source/allocation versions and overlap, and freeze the proposal; `requires_review` comes from trusted business policy |
| `apply_proposal_in_transaction` | Check the proposal event version, source, current ledger, exact balance, team/Archive access and independent reviewer; append the whole effective group |
| `record_review_outcome_in_transaction` | Record return/rejection/withdrawal with its actual decision reason; this alone does not restore a Case or resolve its issue |
| `protect_ledger_in_transaction` | Record a verified approval/completion's reliance on the expected current ledger and linked Cases, in the same transaction as that conclusion |
| `load_operation` | Recover the original actor's operation result; reusing the operation identity with different content is a conflict |

Use the actual typed signatures in the module. `OperationResult` returns the operation, resource and version plus genuinely affected Case IDs where relevant. Monetary inputs use exact decimal strings. The demonstrator supports AUD cents; nonpositive/negative-source amounts, unsupported precision/currency, unknown basis and unresolved source conflicts need the separate evidence review path. A Case's expected amount is not a cap on its allocation.

Lock order is **operation identity → sorted source names → sorted payment IDs → draft when needed → sorted Case IDs**. Source locks share the existing actual-payment import namespace. A transaction touching several payments must acquire its complete resource set before Case locks. Never wait for user input or network calls while holding these short transaction locks. SQLite write entry points acquire a write transaction; PostgreSQL uses transaction advisory locks and row locks.

Material editors come from authenticated saved changes and retained parent-proposal lineage, not a client-supplied list. For amendments/resubmissions, the business route must resolve the retained parent proposal from its workflow and pass `based_on_proposal_id`; it must not let the browser erase that lineage. The submitter and material editors cannot review their version. Account administration alone grants no financial capability.

Source tokens describe meaningful evidence rather than delivery IDs or filenames. An identical repeat must not invalidate a valid draft merely because another import attempt exists. A changed token requires a fresh preview and confirmation. Source-correction adjudication remains 03/02 work; this module must not silently adopt a conflicting currency or replace original payment evidence.

02/03 must additionally enforce their matching, coverage, accepted-difference and payment-completion rules. Before preserving an original conclusion after rejection, 03 checks each Case's original completion and all current blockers. Before any new approval/completion relies on an allocation, it records the protection in the same transaction. The foundation never sets Paid/Reconciled or accepts a new variance automatically.

When integrating the existing comparison workflow, 02 must account for retained legacy `ReconciliationPayment` inclusions before enabling new allocation writes. Existing payment use must be explicitly carried into the effective ledger or held for review; a missing new ledger row does not establish that previously used evidence is unallocated. Do not add both a legacy full-row inclusion and a new allocation to the same Case total.

## Reviewable email candidates

`GET /api/email-intake/{message_id}/extraction` returns the retained message hash, extraction version, `review_required` status and candidates. Each candidate contains:

- Classification: `expected_request`, `actual_payment`, `supporting_evidence` or `unknown`, with its reason.
- Per-field raw/suggested/alternative values and issues, with part/file/page/row/line/cell/snippet provenance where available.
- Same-team Case suggestions and the evidence/conflicts supporting them. External Payment Reference, labelled internal Payment ID and composite obligation attributes remain distinct; amount/name alone never identifies a Case.
- Proposed Case values and explicit limitations when the existing Case model cannot corroborate recipient Zid, Program or payroll ticket.

The extractor uses bounded labelled text and spreadsheet cells. Digital PDF text retains page boundaries. Scans, unsupported material, conflicting fields, formulas and ambiguous dates remain manual-review items. XLSX numeric source literals are checked without allowing a binary-float conversion to hide excess precision. Hours/rates retain their exact values and are validated by the existing Case import schema rather than being treated as currency cents.

`POST /api/email-intake/{message_id}/candidate-previews` requires:

```json
{
  "source_sha256": "<hash returned by extraction>",
  "extraction_version": "<version returned by extraction>",
  "rows": [{
    "candidate_id": "<selected candidate>",
    "classification": "expected_request",
    "values": {"subject": "Human-checked payment request"}
  }],
  "review_note": "Checked the selected fields against the retained source."
}
```

The response is `{batch: ImportBatchOut, extraction_version, candidate_ids, issues}`. The `batch` is a real existing Case-import preview; missing/invalid fields remain preview errors. Original bytes, extraction anchors, reviewed values and the note are retained. Explicit confirmation continues through `POST /api/case-imports/{id}/confirm`. Extraction and preview do not create Cases, actual payments or a Paid state.

The current Case import core may uppercase an external Payment Reference. This adapter exposes the actual interpreted values/normalizations and an issue; 03 owns the permanent identifier correction and legacy-data treatment. Actual-payment candidates must go to 03's payment-evidence preview, not this expected-request path. 05 consumes these endpoints in its UI.

Digital PDF extraction runs in the existing resource-limited Linux subprocess. Where those resource limits cannot be enforced (including the current macOS path), the parser reports manual review. Scans are not claimed to have undergone OCR.
