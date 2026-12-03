# Deprecated Case permission and audit contract — 01 → 03/05

> Historical Phase 2 contract. The 30 October [Phase 3 requirements](phase3/requirements.md), particularly R27–R29, supersede its undecided mutation permissions and queue behavior: the label is Archive, existing-scope business users may archive, only Supervisors restore, and unresolved financial tasks remain visible. See the [assigned implementation](phase3/tasks/03.md). This notice records the new requirements; it does not claim the Phase 3 lifecycle is already implemented.

Owner decision: 27 October 2026. Jira: EA-55 / EA-57 / EA-59.

Deprecated is a separate soft-deletion flag. Preserve the original business stage,
Case, evidence, source imports, comments and audit history permanently. Current work
queues/workload omit deprecated Cases; historical queries and reporting must retain
their records according to 02/03's documented reporting rules. No timer, hard-delete
endpoint, cascade deletion or purge process is authorised.

The shared backend function `require_deprecated_case_view(principal, trusted_team_id)`
requires Operations and `case_supervisor`, with the existing team boundary. A Supervisor
from another team receives 404. EA rule administration and account administration are
separate capabilities and do not confer this access.

03 must apply this policy after loading the Case's trusted team, including direct-ID
detail, evidence and audit routes, not just the UI/list filter. 05 uses the guarded API
for the Deprecated view. The integrated 01/03 implementation guards Case reads, writes, import snapshots and retained
email sources using the same Operations, Supervisor and trusted-team boundaries.

The shared audit whitelist accepts:

| Field/event | Contract |
| --- | --- |
| `deprecated` | Boolean independent of `stage`, derived from `deprecated_at` |
| `is_deprecated` | Reserved compatibility audit vocabulary; the Case API uses `deprecated` |
| `deprecated_at`, `deprecated_by_user_id` | Server UTC time and authenticated actor |
| `deprecation_reason` | Human-entered reason retained with the event |
| `case.deprecated` | Before/after state, existing stage/version, required audit reason |
| `restored_at`, `restored_by_user_id`, `restoration_reason`, `case.restored` | Reserved vocabulary only; not permission to expose restoration |

Both named events and changes to `is_deprecated` require an audit reason. Use the shared
`append_event` transaction and hash chain. Do not rewrite or remove earlier events when
the flag changes. Persist the state change and audit append in the same transaction,
using the Case version check to reject stale concurrent edits.

Before enabling a mutation, the owner must decide who can deprecate, whether restoration
exists and which role can restore. The current read policy does not imply any of those
permissions. 03 should keep mutation routes unavailable until that contract is confirmed.

A source or import batch linked to any Deprecated Case is Supervisor-only, including
mixed batches with active Cases. Apply this before list pagination and to direct detail,
original/part downloads, history, preview and confirmation replay. Keep all original
bytes and links. Active Cases remain accessible through their own guarded Case routes.
The private delivery receiver may acknowledge a duplicate without disclosing source
contents. Restoration and broader mixed-source access remain unavailable.
