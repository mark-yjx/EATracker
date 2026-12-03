// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import AllocationPanel from "./AllocationPanel.tsx"
import AllocationLineNavigator from "./AllocationLineNavigator.tsx"
import {
  sampleWorkspace,
  samplePreview,
  sampleProposal,
} from "./workflowFixtures.ts"
import type { WorkflowServices } from "./workflow.ts"
import { mockNativeDialog } from "../test/dialogEnvironment.ts"
import { deferred } from "../test/fixtures.ts"
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({ label, value, onChange, error, disabled }: any) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        aria-invalid={!!error}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && <span>{error}</span>}
    </label>
  ),
}))
vi.mock("../cases/CommentEditor.tsx", () => ({
  default: ({ label, value, onChange, disabled }: any) => (
    <textarea
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}))
vi.mock("./AllocationCasePicker.tsx", () => ({
  default: ({ label, value, candidates, onChange, invalid }: any) => (
    <select
      aria-label={label}
      aria-invalid={!!invalid}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      <option value={0}>Choose Case</option>
      {candidates.map((c: any) => (
        <option key={c.case_id} value={c.case_id}>
          Case {c.case_id}
        </option>
      ))}
    </select>
  ),
}))
vi.mock("./ProposalReviewPanel.tsx", () => ({
  default: ({ proposal, onRevise, onReview, locked }: any) => (
    <div>
      <button disabled={!onRevise || locked} onClick={onRevise}>
        Revise {proposal.id}
      </button>
      <button
        disabled={locked}
        onClick={() =>
          onReview({
            proposal_id: proposal.id,
            expected_version: proposal.version,
            action: "approve",
            reason: "Verified",
          })
        }
      >
        Review {proposal.id}
      </button>
    </div>
  ),
}))
vi.mock("./SourceReviewPanel.tsx", () => ({
  default: ({ onChanged }: any) => (
    <button onClick={onChanged}>Source changed</button>
  ),
}))
const apiFor = (workspace = sampleWorkspace()): WorkflowServices => ({
  workspace: vi.fn().mockResolvedValue(workspace),
  saveDraft: vi
    .fn()
    .mockImplementation(async (input) => ({
      id: input.draft_id ?? "draft-new",
      version: input.expected_draft_version + 1,
      source_version: input.source_version,
      allocation_version: input.allocation_version,
      lines: input.lines,
      reason: input.reason,
    })),
  preview: vi.fn().mockResolvedValue(samplePreview()),
  confirm: vi
    .fn()
    .mockImplementation(async (input) => ({
      id: input.operation_id,
      state: "succeeded",
      message: "Applied",
    })),
  review: vi
    .fn()
    .mockImplementation(async (input) => ({
      id: input.operation_id,
      state: "succeeded",
      message: "Reviewed",
    })),
  operation: vi
    .fn()
    .mockImplementation(async (id) => ({
      id,
      state: "succeeded",
      message: "Recovered",
    })),
})
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  mockNativeDialog()
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    queueMicrotask(() => fn(0))
    return 1
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function setup(
  workspace = sampleWorkspace(),
  props: Record<string, unknown> = {},
) {
  const api = apiFor(workspace)
  const view = render(
    <AllocationPanel
      services={api}
      scope="allocation-paths"
      actorId="actor"
      showSourceReview={false}
      {...props}
    />,
  )
  await waitFor(() =>
    expect(screen.queryByText("Loading allocation…")).toBeNull(),
  )
  return { api, ...view }
}
async function tool(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Allocation options" }))
  fireEvent.click(await screen.findByRole("button", { name }))
}
const amount = (index = 1) =>
  screen.getByLabelText(`Allocation amount ${index} (AUD)`)
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
test("editing, selecting and removing lines updates the complete group without a write", async () => {
  const { api } = await setup()
  change("Case 1", "3")
  change("Attribution evidence 1", "Payroll confirmation")
  change("Whole-group reason", "Reviewed all lines")
  fireEvent.click(screen.getByRole("button", { name: "Remove line 2" }))
  fireEvent.click(screen.getByRole("button", { name: "Add allocation line" }))
  expect((screen.getByLabelText("Case 2") as HTMLSelectElement).value).toBe("0")
  fireEvent.click(screen.getByRole("button", { name: "Remove line 2" }))
  await tool("Save draft")
  await waitFor(() => expect(api.saveDraft).toHaveBeenCalled())
  expect(vi.mocked(api.saveDraft).mock.calls[0][0]).toMatchObject({
    lines: [{ case_id: 3, attribution: "Payroll confirmation" }],
    reason: "Reviewed all lines",
  })
  expect(api.confirm).not.toHaveBeenCalled()
})
test.each([true, false])(
  "adding the current Case uses source attribution only when evidenced: %s",
  async (matched) => {
    const w = sampleWorkspace()
    w.draft = null
    w.current_lines = []
    if (matched) w.candidates[2].source_attribution = "Reference matches"
    await setup(w, { comparisonCaseId: 3 })
    fireEvent.click(screen.getByRole("button", { name: "Add allocation line" }))
    expect((screen.getByLabelText("Case 1") as HTMLSelectElement).value).toBe(
      "3",
    )
    expect(
      (screen.getByLabelText("Attribution basis 1") as HTMLSelectElement).value,
    ).toBe(matched ? "source_identifier" : "supporting_evidence")
    if (matched) {
      expect(screen.getByText("Reference matches")).toBeTruthy()
      change("Attribution basis 1", "supporting_evidence")
      expect(screen.getByLabelText("Attribution evidence 1")).toBeTruthy()
    }
  },
)
test.each(["cancel", "accept", "clean"])(
  "restore a saved draft respects unsaved work: %s",
  async (mode) => {
    const confirm = vi
      .spyOn(window, "confirm")
      .mockReturnValue(mode === "accept")
    const { api } = await setup()
    if (mode !== "clean")
      fireEvent.change(amount(), { target: { value: "77" } })
    await tool("Restore saved draft")
    expect((amount() as HTMLInputElement).value).toBe(
      mode === "cancel" ? "77" : "1000.00",
    )
    expect(confirm).toHaveBeenCalledTimes(mode === "clean" ? 0 : 1)
    expect(api.saveDraft).not.toHaveBeenCalled()
    if (mode !== "cancel")
      expect(screen.getByText("Private draft restored.")).toBeTruthy()
  },
)
test.each(["cancel", "accept", "clean"])(
  "fixed proposal revision preserves its provenance: %s",
  async (mode) => {
    const w = sampleWorkspace()
    const p = sampleProposal()
    p.lines = [{ case_id: 3, amount: "75.00", attribution: "Fixed evidence" }]
    p.reason = "Fixed reason"
    w.proposals = [p]
    vi.spyOn(window, "confirm").mockReturnValue(mode === "accept")
    const { api } = await setup(w)
    if (mode !== "clean")
      fireEvent.change(amount(), { target: { value: "77" } })
    fireEvent.click(screen.getByRole("button", { name: `Revise ${p.id}` }))
    if (mode === "cancel") {
      expect((amount() as HTMLInputElement).value).toBe("77")
      return
    }
    expect((amount() as HTMLInputElement).value).toBe("75.00")
    expect(
      screen.getByText(new RegExp(`Revision of fixed proposal ${p.id}`)),
    ).toBeTruthy()
    await tool("Save draft")
    await waitFor(() => expect(api.saveDraft).toHaveBeenCalled())
    expect(vi.mocked(api.saveDraft).mock.calls[0][0]).toMatchObject({
      draft_id: null,
      based_on_proposal_id: p.id,
      reason: "Fixed reason",
    })
  },
)
test("proposal review forwards fixed version and a new operation id", async () => {
  const w = sampleWorkspace()
  const p = sampleProposal()
  w.proposals = [p]
  const { api } = await setup(w)
  fireEvent.click(screen.getByRole("button", { name: `Review ${p.id}` }))
  await waitFor(() => expect(api.review).toHaveBeenCalled())
  expect(vi.mocked(api.review).mock.calls[0][0]).toMatchObject({
    proposal_id: p.id,
    expected_version: p.version,
    operation_id: expect.any(String),
  })
})
test.each(["zero", "case", "evidence", "duplicate", "reason", "empty"])(
  "compact check focuses invalid %s and never writes",
  async (problem) => {
    const w = sampleWorkspace()
    if (problem === "zero") w.draft!.lines[0].amount = "0"
    if (problem === "case") w.draft!.lines[0].case_id = 999
    if (problem === "evidence") w.draft!.lines[0].attribution = ""
    if (problem === "duplicate")
      w.draft!.lines[1].case_id = w.draft!.lines[0].case_id
    if (problem === "reason") {
      w.current_lines = [...w.draft!.lines]
      w.draft!.reason = ""
    }
    if (problem === "empty") {
      w.draft!.lines = []
      w.current_lines = []
    }
    const { api } = await setup(w, { compact: true })
    fireEvent.submit(
      screen.getByRole("form", { name: "Private allocation draft" }),
    )
    await waitFor(() =>
      expect(screen.getAllByRole("alert").length).toBeGreaterThan(0),
    )
    expect(api.saveDraft).not.toHaveBeenCalled()
    expect(api.preview).not.toHaveBeenCalled()
    if (problem === "duplicate")
      expect(screen.getByLabelText("Case 2").getAttribute("aria-invalid")).toBe(
        "true",
      )
  },
)
test.each([
  "missing attribution",
  "invalid id",
  "invalid amount",
  "zero amount",
  "missing reason",
  "empty",
])("legacy draft preview rejects %s", async (problem) => {
  const w = sampleWorkspace()
  const line = w.draft!.lines[0]
  if (problem === "missing attribution") line.attribution = ""
  if (problem === "invalid id") line.case_id = 0
  if (problem === "invalid amount") line.amount = "12e1"
  if (problem === "zero amount") line.amount = "0.00"
  if (problem === "missing reason") w.draft!.reason = ""
  if (problem === "empty") w.draft!.lines = []
  const { api } = await setup(w)
  await tool("Review saved draft")
  expect(screen.getByRole("alert").textContent).toContain(
    "Provide positive exact amounts",
  )
  expect(api.preview).not.toHaveBeenCalled()
})
test.each(["wrong id", "same version"])(
  "unconfirmed draft receipt retains entered values: %s",
  async (problem) => {
    const { api } = await setup()
    vi.mocked(api.saveDraft).mockResolvedValue({
      ...sampleWorkspace().draft!,
      id:
        problem === "wrong id" ? "another-draft" : sampleWorkspace().draft!.id,
    })
    fireEvent.change(amount(), { target: { value: "77" } })
    await tool("Save draft")
    await screen.findAllByText(
      "The saved draft version could not be confirmed.",
    )
    expect((amount() as HTMLInputElement).value).toBe("77")
    expect(api.preview).not.toHaveBeenCalled()
  },
)
test.each(["version", "source", "allocation", "error", "unknown"])(
  "preview does not authorize confirmation after %s failure",
  async (problem) => {
    const { api } = await setup()
    const p = samplePreview()
    if (problem === "version") p.draft_version++
    if (problem === "source") p.source_version = "changed"
    if (problem === "allocation") p.allocation_version++
    if (problem === "error" || problem === "unknown")
      vi.mocked(api.preview).mockRejectedValue(
        problem === "error" ? new Error("Preview unavailable") : null,
      )
    else vi.mocked(api.preview).mockResolvedValue(p)
    await tool("Review saved draft")
    await screen.findByRole("alert")
    expect(
      screen.queryByRole("dialog", { name: "Check allocation" }),
    ).toBeNull()
    expect(api.confirm).not.toHaveBeenCalled()
  },
)
test.each(["resolve", "reject"])(
  "late preview %s is ignored after unmount",
  async (mode) => {
    const { api, unmount } = await setup()
    const pending = deferred<ReturnType<typeof samplePreview>>()
    vi.mocked(api.preview).mockReturnValue(pending.promise)
    await tool("Review saved draft")
    const signal = vi.mocked(api.preview).mock.calls[0][1]!
    unmount()
    await act(async () => {
      if (mode === "resolve") pending.resolve(samplePreview())
      else pending.reject(new Error("late"))
    })
    expect(signal.aborted).toBe(true)
    expect(api.confirm).not.toHaveBeenCalled()
  },
)
test("source options, back, done and source review refresh are reachable", async () => {
  const onChanged = vi.fn()
  const { api } = await setup(sampleWorkspace(), {
    compact: true,
    showSourceReview: true,
    onChanged,
  })
  await tool("Payment source")
  expect(screen.getByRole("dialog", { name: "Payment source" })).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Back" }))
  fireEvent.click(screen.getByRole("button", { name: "Payment source" }))
  fireEvent.click(screen.getByRole("button", { name: "Source changed" }))
  await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
  expect(api.workspace).toHaveBeenCalledTimes(2)
  fireEvent.click(screen.getByRole("button", { name: "Allocation options" }))
  fireEvent.click(screen.getByRole("button", { name: "Done" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})
test("recheck sends the current Case version and trimmed evidence reason", async () => {
  const w = sampleWorkspace()
  const api = apiFor(w)
  api.compare = vi
    .fn()
    .mockImplementation(async (input) => ({
      id: input.operation_id,
      state: "succeeded",
      message: "Compared",
    }))
  render(
    <AllocationPanel
      services={api}
      scope="compare"
      actorId="actor"
      comparisonCaseId={1}
      comparisonCaseVersion={9}
      showSourceReview={false}
    />,
  )
  await screen.findByLabelText("Allocation amount 1 (AUD)")
  await tool("Recheck evidence")
  change("Comparison reason", "  Checked payroll evidence  ")
  fireEvent.click(screen.getByRole("button", { name: "Run check" }))
  await waitFor(() => expect(api.compare).toHaveBeenCalled())
  expect(vi.mocked(api.compare).mock.calls[0][0]).toMatchObject({
    expected_case_version: 9,
    reason: "Checked payroll evidence",
  })
})
test("compact navigator keeps selection on the remaining line after removal", async () => {
  await setup(sampleWorkspace(), { compact: true })
  fireEvent.click(screen.getByRole("button", { name: "Next allocation line" }))
  expect(amount(2)).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", { name: "Previous allocation line" }),
  )
  expect(amount(1)).toBeTruthy()
  change("Allocation line to edit", "1")
  fireEvent.click(screen.getByRole("button", { name: "Remove line 2" }))
  expect(amount(1)).toBeTruthy()
  expect(
    screen.queryByRole("navigation", { name: "Allocation lines" }),
  ).toBeNull()
})
test.each(["above", "below", "inside", "absent"])(
  "navigator scrolls only its bounded list: %s",
  async (where) => {
    const w = sampleWorkspace()
    const lines = w.draft!.lines
    const onSelect = vi.fn()
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const selected =
          this.getAttribute("aria-label") === "Edit allocation line 2"
        const top = selected && where === "above" ? 50 : 100
        const bottom = selected && where === "below" ? 250 : 200
        return {
          top,
          bottom,
          height: bottom - top,
          left: 0,
          right: 100,
          width: 100,
          x: 0,
          y: top,
          toJSON() {},
        }
      },
    )
    const { container } = render(
      <AllocationLineNavigator
        lines={lines}
        workspace={w}
        active={where === "absent" ? 4 : 1}
        editorId="editor"
        onSelect={onSelect}
      />,
    )
    expect(container.querySelector(".allocation-line-list")!.scrollTop).toBe(
      where === "above" ? -50 : where === "below" ? 50 : 0,
    )
    fireEvent.click(
      screen.getByRole("button", { name: "Edit allocation line 1" }),
    )
    expect(onSelect).toHaveBeenCalledWith(0)
  },
)
test("navigator identifies unknown currency and incomplete amount instead of inventing money", () => {
  const w = sampleWorkspace()
  w.amount = null
  const lines = [
    { case_id: 0, amount: "", attribution: "" },
    { case_id: 2, amount: "5.00", attribution: "Evidence" },
  ]
  render(
    <AllocationLineNavigator
      lines={lines}
      workspace={w}
      active={0}
      editorId="editor"
      onSelect={vi.fn()}
    />,
  )
  expect(
    screen.getByRole("button", { name: "Edit allocation line 1" }).textContent,
  ).toContain("Amount needed")
  expect(
    screen.getByRole("button", { name: "Edit allocation line 2" }).textContent,
  ).toContain("5.00 · currency unknown")
})

test('reports a confirmed Case amount separately from an edited draft and avoids duplicate preselection', async () => {
  const w = sampleWorkspace()
  w.current_lines = [...w.draft!.lines]
  const changed = vi.fn()
  await setup(w, { comparisonCaseId: 1, onCaseAmountChange: changed })
  expect(changed).toHaveBeenLastCalledWith({ amount: '1000.00', draft: false })
  fireEvent.click(screen.getByRole('button', { name: 'Add allocation line' }))
  expect((screen.getAllByRole('combobox', { name: /Case/ }).at(-1) as HTMLSelectElement).value).toBe('0')
})
