# Task workspace redesign

Approved scope: daily Operations work first; separate Payroll and supervisor Insights; current task first on Case pages. Extend the existing the organization visual system.

Workspace leads with the work queue and compact update discovery. Payroll leads with the nearest active cutoff and pay date, a chronological cycle list, separate reminder rules and human-readable configuration history. Editing uses a focused side panel on large screens and a full-height sheet on phones.

Case pages expose current action, owner and deadline immediately. Stage recording remains a deliberate separate action. Three stable work areas hold case information, payment evidence and activity. Switching areas preserves forms; deep links open the appropriate area.

Insights uses team-scoped server aggregates over every matching Case, not the current page. In-progress work excludes only Reconciled. Paid Cases remain open until reconciliation. Age is calendar days since creation in Sydney, not hours worked. Risk categories overlap. Every count links to the identical workspace filter.

Motion thesis: the focused editor entering and leaving explains the change from reading to editing; a brief work-area transition preserves context; confirmed saves receive textual feedback. Use 160–240 ms transitions, no page-load choreography, no automatic number counting, and an intentional reduced-motion path. Default content remains visible.

Verification: unit and API regression tests, team permission and aggregate/drill-down tests, browser workflows at desktop/tablet/phone widths, keyboard focus, draft preservation, failed saves, reduced motion and no horizontal overflow. Run service and browser test infrastructure on T14s.


## GitHub Insights direction confirmed during implementation

The user selected repository Insights as the reference: left section navigation,
period filters, activity trends and contributor lists. Insights now separates
Overview, Work allocation and Processing activity. Historical activity covers
Case creation, completed tasks and recorded handovers from existing audit events,
using Sydney days and 7/30/90-day periods. These event counts include Cases now
reconciled, whereas the current-workload section excludes Reconciled. A cycle
filter uses the current Case cycle assignment; this is stated beside the report.
No historical backlog, effort score or inferred productivity trend is invented.

The chart has exact daily data and a labelled day selector, so inspection does
not depend on small bars, pointer hover or colour. GitHub reference:
https://docs.github.com/en/repositories/viewing-activity-and-data-for-your-repository
