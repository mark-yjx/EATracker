// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type {
  InvestigationRecord,
  InvestigationSubmission,
} from "./investigation.ts"
import type { ReconciliationViewState } from "./view.ts"
import { ApiError, NetworkError } from "../api/http.ts"
const observed = vi.hoisted(() => ({
  save: null as ((
    input: InvestigationSubmission,
  ) => Promise<InvestigationRecord>) | null,
  reload: null as (() => Promise<InvestigationRecord>) | null,
  state: null as ReconciliationViewState | null,
}))
vi.mock("./InvestigationPanel.tsx", () => ({
  default: ({
    onSave,
    onReload,
    canRecord,
    run,
  }: {
    onSave: typeof observed.save
    onReload: typeof observed.reload
    canRecord: boolean
    run: { version: number }
  }) => {
    observed.save = onSave
    observed.reload = onReload
    return (
      <p>
        Investigation {canRecord ? "editable" : "retained"} · run {run.version}
      </p>
    )
  },
}))
vi.mock("./ReconciliationPanel.tsx", () => ({
  default: ({
    state,
    onRefresh,
  }: {
    state: ReconciliationViewState
    onRefresh: () => void
  }) => {
    observed.state = state
    return <button onClick={onRefresh}>Refresh comparison {state.kind}</button>
  },
}))
import ReconciliationReview from "./ReconciliationReview.tsx"
import { reviewScenarios } from "./reviewFixtures.ts"
const input = (): InvestigationSubmission => ({
  status: "investigating",
  note: "Checked synthetic source",
  finance_contact: "",
  evidence_reference: "Synthetic row",
  submission_id: "submission-1",
  expected_version: 1,
  run_id: "synthetic-run",
  run_version: 2,
})
beforeEach(() => {
  window.history.replaceState(null, "", "/")
  observed.save = null
  observed.reload = null
})
afterEach(cleanup)

test.each(reviewScenarios)(
  "preview scenario %s changes the retained comparison state",
  (scenario) => {
    window.history.replaceState(null, "", `/?scenario=${scenario}`)
    render(<ReconciliationReview />)
    expect((screen.getByLabelText("Scenario") as HTMLSelectElement).value).toBe(
      scenario,
    )
    fireEvent.change(screen.getByLabelText("Panel width"), {
      target: { value: "520" },
    })
    expect(
      document.querySelector<HTMLElement>(".reconciliation-review-panel")?.style
        .maxWidth,
    ).toBe("520px")
    if (observed.state?.kind === "ready" || observed.state?.kind === "stale") {
      const version = observed.state.snapshot.run_version
      fireEvent.click(
        screen.getByRole("button", { name: "Simulate new comparison" }),
      )
      expect(observed.state.snapshot.run_version).toBe(version + 1)
    }
    fireEvent.change(screen.getByLabelText("Scenario"), {
      target: { value: "error" },
    })
    fireEvent.click(
      screen.getByRole("button", { name: "Refresh comparison error" }),
    )
    expect(observed.state?.kind).toBe("ready")
  },
)

test("unknown preview URLs fall back to below-expected without inventing a new scenario", () => {
  window.history.replaceState(null, "", "/?scenario=invalid")
  render(<ReconciliationReview />)
  expect((screen.getByLabelText("Scenario") as HTMLSelectElement).value).toBe(
    "under",
  )
})

test("synthetic investigation saves once, replays by submission ID and rejects a stale distinct write", async () => {
  render(<ReconciliationReview />)
  const saved = await observed.save!(input())
  expect(saved.version).toBe(2)
  expect(saved.entries).toHaveLength(1)
  expect((await observed.save!(input())).entries).toHaveLength(1)
  await expect(
    observed.save!({ ...input(), submission_id: "different" }),
  ).rejects.toBeInstanceOf(ApiError)
  const copy = await observed.reload!()
  copy.entries.length = 0
  expect((await observed.reload!()).entries).toHaveLength(1)
})

test.each(["conflict", "denied", "lost"])(
  "synthetic %s outcome models recovery without automatic replacement writes",
  async (mode) => {
    render(<ReconciliationReview />)
    fireEvent.change(screen.getByLabelText("Preview save outcome"), {
      target: { value: mode },
    })
    await expect(observed.save!(input())).rejects.toBeInstanceOf(
      mode === "lost" ? NetworkError : ApiError,
    )
    const saved = await observed.reload!()
    expect(saved.entries.length).toBe(mode === "lost" ? 1 : 0)
    if (mode !== "lost")
      expect(
        (await observed.save!({ ...input(), expected_version: saved.version }))
          .entries,
      ).toHaveLength(1)
  },
)
