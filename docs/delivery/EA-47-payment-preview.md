# EA-47: live payment preview and stage styling

Owner: the workflow developer. Parent: EA-45. Updated 21 October 2026: local implementation and verification completed; remote review and acceptance remain separate.

## Outcome and scope

the client representative's 19 October feedback asks for an immediate Hours × Rate preview and consistent stage colours across the workspace and actions.


Preserve the Sprint 1 workflow and Result-area fixes already merged through !52. EA-38 role-entry fixes are merged through !46; !53 was duplicate tracking. Implementation starts from current main `14d1854`, integrated into !56's original handoff history.

## Acceptance criteria

- Recalculate the draft total while hours or rate changes, with the application's documented decimal and rounding rules. Cover fractional inputs and repeated edits.
- Blank or invalid inputs show an unavailable preview and a useful validation message; never silently convert them to zero. Preview does not save data or claim an approved EA calculation.
- Use one stage-to-style mapping for cards, labels and relevant actions. Retain readable stage text so colour is not the only signal.
- Verify keyboard focus, contrast, small text and the actual browser viewport at normal and enlarged zoom. Preserve useful Result-area content without clipping.
- Coordinate the shared styling contract with the interface developer's EA-46 / !55. Do not introduce guessed business states or an automatic workflow transition.

## Delivery and verification

The task-owner comment supplied by the user confirms v1: Draft contract amount = Hours × Agreed Rate beside the full Case inputs. Exact-decimal ROUND_HALF_UP to two amount decimals, with the existing two-decimal input limits (Hours: eight integer digits, Rate: ten). Hours zero is explicitly identified and unavailable because formal calculation requires positive hours; zero rate is valid. Empty/partial/invalid values are never silently treated as zero.

Formal Result remains independent. Draft or saved input differences show **Inputs changed — recalculate**; cancel restores the latest saved preview and correct freshness. Failed/conflicting saves preserve the draft and existing recovery controls. Saving never calculates automatically. Reconciliation Expected remains saved Above EA, never the draft contract amount.

Shared stage API and colours: [stage-styling-contract.md](stage-styling-contract.md). Current Workspace, details, progress and target-stage actions consume it. The integration follow-up below includes !55's inline-review code; independent acceptance remains pending.

Before marking Ready: typecheck and build; meaningful decimal/validation tests; browser evidence for live edits, invalid input, stage consistency and viewport/zoom behaviour. the integration maintainer verifies the integrated flow under EA-39 / !50.

Implementation commit: `c19f6c5`, following main integration `ecdbc8c`. Six new browser scenarios cover edits/validation/cancel, conflict, uncertain-save recovery, real save then explicit calculation/versioning, all six stage styles and target actions, keyboard/stage consistency, 320px viewport and real 200% browser zoom. The zoom fixture uses Chrome's `tabs.setZoom`, verifies the returned zoom and actual layout width, and is test-only.

Final local checks: **118 frontend unit tests passed**; typecheck and both builds passed; unchanged CI browser config at 4173 with Node 22, Chromium and real PostgreSQL 17: **61 passed, 4 optional auth-live skipped, 0 failures**. Implementation and evidence are ready for technical handoff now; remote CI and collaborator acknowledgement remain outstanding.

Detailed evidence: payment-preview verification. Remote Linux CI, !55 integration, deployment and the integration maintainer's !50 acceptance are not claimed. No backend/API or reconciliation changes are introduced.

## Main integration follow-up — 21 October 2026

Integrate main `1756f8a4` while retaining the original commits. Resolve the Case page
overlap by keeping both draft calculation inputs and the live saved reconciliation
panel, including its existing write locks. Inherit main's Vitest setup and bounded
CI artifact upload; the earlier remote browser job passed all 61 runnable tests
before failing with HTTP 413 while uploading the full screenshot archive.

Run the new preview/style tests through Vitest. Extend the real API integration
regression to edit the draft contract from AUD 850 to AUD 1,700 while Expected stays
AUD 400 and variance stays -AUD 10, block investigation writes during editing, and
restore the saved preview on cancellation. This does not create a calculation or
change payment evidence.

Local integration checks on Node 22.22.0: 39 frontend test files / 208 tests passed,
TypeScript passed, and normal/design-review builds passed. The complete remote
pipeline result is recorded on !56 after pushing this integration. The earlier
Windows evidence above remains attributed to its original revision; independent
!50 acceptance and customer acceptance are still outstanding.
