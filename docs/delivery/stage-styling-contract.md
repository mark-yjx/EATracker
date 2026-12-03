# Shared stage presentation contract — EA-47 / !56

Implementation handoff for the interface developer / EA-46 / !55, 21 October 2026.
This is the exported API. The integration follow-up incorporates main `1756f8a4`,
including !55's read-only review and its payment/action dependencies. Its Workspace
progress and stage filters consume the same mapping; independent acceptance remains
separate from the integrated CI recorded on !56.

## API

`frontend/src/cases/stageStyle.ts` exports:

- `stageStyles`: exhaustive mapping of the existing `LifecycleStage` union.
- `stageStyle(stage: string)`: `{ label, className, foreground, background }`;
  unknown values retain their reported text as `Unknown stage: …` with neutral
  styling. Never infer a stage from payment, blockers or finance follow-up.
- `stageColors(stage: string)`: CSS custom properties `--stage-ink` and
  `--stage-surface`. Apply with `style={stageColors(stage) as CSSProperties}`.

Import `stage-style.css`, use `stage-tone` plus `stageStyle(stage).className`,
and consume the variables for any new stage label/card border. Existing
`<StageProgress stage={record.stage} variant="compact" … />` already adopts the
mapping, so !55's Workspace progress does not need another colour table.
Use the **target stage** for a stage-move action and the **current stage** for a
Case label/card. Other buttons, blocker alerts, payment differences and finance
follow-up keep their independent semantics.

| Server stage / visible label | Class | Foreground | Background |
| --- | --- | --- | --- |
| Requested | `stage-requested` | `#394555` | `#eef1f5` |
| Approved | `stage-approved` | `#244e7c` | `#eaf2fc` |
| Submitted to HR | `stage-submitted` | `#623b82` | `#f3ecfa` |
| Payroll Processing | `stage-processing` | `#744609` | `#fff3d9` |
| Paid | `stage-paid` | `#175c50` | `#e6f5f0` |
| Reconciled | `stage-reconciled` | `#275727` | `#eaf5e8` |

All six foreground/background pairs pass the small-text 4.5:1 contrast test.
Visible stage names and progress positions remain available without colour.
Mapping lookup is presentation only: allowed moves always come from the server.

## Payment boundary

`DraftContractAmount` previews Hours × Agreed Rate on the full Case editor.
It uses exact integer arithmetic and rounds half up to cents, without saving or
creating a calculation. It is **not** Expected for !54 / !58. Reconciliation's
Expected remains the saved formal calculation's **Above EA supplement**.
Base EA, Above EA, calculation version and EA rule version remain backend-owned.

Do not copy draft values into !55's saved-amount review. Preserve its existing
read-only semantics. Reuse this mapping when integrating; no changes to !55's
CaseReview, reconciliation or due-action modules are needed in this slice.
