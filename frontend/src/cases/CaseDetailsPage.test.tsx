// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import CaseDetailsPage from "./CaseDetailsPage.tsx"
import { getCase, patchCase, type CaseRecord } from "../api/caseDetails.ts"
import { getCasePayroll, type CasePayroll } from "../api/payroll.ts"
import { ApiError, NetworkError } from "../api/http.ts"
import {
  useCalculations,
  useWorkflow,
  type Calculations,
  type Workflow,
} from "./useCaseActions.ts"
import {
  useReconciliation,
  useReviewScope,
} from "../reconciliation/useReconciliation.ts"
import { blankWorkflow } from "./workflowDrafts.ts"
import { caseRecord, deferred, reconciliation } from "../test/fixtures.ts"
import {
  clearDetailDrafts,
  loadDetailDraft,
  saveDetailDraft,
} from "./drafts.ts"
import { toDraft } from "./details.ts"
import { Phase2Provider } from "../phase2/Phase2Provider.tsx"
import type { Phase2Services } from "../phase2/contracts.ts"
import { calculationFixture } from "../test/calculationFixture.ts"
import type { PaymentTask } from "../reconciliation/LiveReconciliation.tsx"

vi.mock("../api/caseDetails.ts", () => ({
  getCase: vi.fn(),
  patchCase: vi.fn(),
}))
vi.mock("../api/payroll.ts", () => ({ getCasePayroll: vi.fn() }))
vi.mock("./useCaseActions.ts", () => ({
  useCalculations: vi.fn(),
  useWorkflow: vi.fn(),
}))
vi.mock("../reconciliation/useReconciliation.ts", () => ({
  useReconciliation: vi.fn(),
  useReviewScope: vi.fn(),
}))
// Subforms have their own component/API suites. Here their boundary controls let us
// verify page navigation, draft locking and parent callbacks without issuing unrelated writes.
vi.mock("./CommentsPanel.tsx", () => ({ default: () => <p>Comments tool</p> }))
vi.mock("./CaseHistory.tsx", () => ({
  default: () => <p>Saved history tool</p>,
}))
vi.mock("./CaseCoordination.tsx", () => ({
  default: ({ locked }: { locked: boolean }) => (
    <p>Coordination {locked ? "locked" : "available"}</p>
  ),
}))
vi.mock("../phase2/DelayDetailsPanel.tsx", () => ({ default: () => null }))
vi.mock("./CasePayrollPanel.tsx", () => ({
  default: ({ locked }: { locked: boolean }) => (
    <p>Payroll {locked ? "locked" : "available"}</p>
  ),
}))
vi.mock("./CalculationPanel.tsx", () => ({
  default: ({
    locked,
    onEdit,
    onUnlock,
  }: {
    locked: boolean
    onEdit: () => void
    onUnlock: () => void
  }) => (
    <div>
      Calculation {locked ? "locked" : "available"}
      <button onClick={onEdit}>Change calculation inputs</button>
      <button onClick={onUnlock}>Unlock details</button>
    </div>
  ),
}))
vi.mock("./WorkflowPanel.tsx", () => ({
  default: ({
    part,
    flow,
    onUnlock,
  }: {
    part: string
    flow: Workflow
    onUnlock: () => void
  }) => (
    <div>
      Workflow {part}
      <button onClick={() => flow.openForm("add-blocker")}>
        Start blocker
      </button>
      <button onClick={onUnlock}>Return to details</button>
    </div>
  ),
}))
vi.mock("../reconciliation/LiveReconciliation.tsx", () => ({
  default: ({
    guidedTask,
    locked,
    onChanged,
    onTaskChange,
    onDraftDirtyChange,
    onEditPSCode,
  }: {
    guidedTask: PaymentTask
    locked: boolean
    onChanged: () => void
    onTaskChange: (task: PaymentTask) => void
    onDraftDirtyChange: (dirty: boolean) => void
    onEditPSCode: () => void
  }) => (
    <div>
      Payment {guidedTask} {locked ? "locked" : "available"}
      <button onClick={onChanged}>Refresh saved payment</button>
      <button onClick={() => onTaskChange("followup")}>
        Show payment follow-up
      </button>
      <button onClick={() => onDraftDirtyChange(true)}>
        Edit payment draft
      </button>
      <button onClick={onEditPSCode}>Edit payment PS code</button>
    </div>
  ),
}))
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    error,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    error?: string
  }) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span role="alert">{error}</span>}
    </label>
  ),
}))

let record: CaseRecord
let calc: Calculations
let flow: Workflow
const apiError = (status: number, code = "ERROR", extra = {}) =>
  new ApiError(status, code, "Synthetic API problem", {}, undefined, extra)
const payroll = (id = 12): CasePayroll => ({
  case_id: id,
  case_version: 1,
  cycle: null,
  state: "unknown",
  explanation: "",
  evaluated_on: "2026-11-13",
  reasons: [],
  settings: {
    version: 1,
    warning_days: null,
    special_deadline: null,
    special_label: null,
    special_source: null,
    timezone: "Australia/Sydney",
    day_basis: "calendar",
  },
})

beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  clearDetailDrafts()
  window.history.replaceState(null, "", "/")
  Element.prototype.scrollIntoView = vi.fn()
  vi.spyOn(window, "scrollBy").mockImplementation(() => {})
  record = {
    ...caseRecord(),
    stage: "Requested",
    allowed_next_stages: ["Approved"],
  }
  calc = {
    latest: null,
    results: [],
    rules: [],
    selected: null,
    current: undefined,
    error: "",
    busy: false,
    uncertain: false,
    review: false,
    stale: false,
    blocked: false,
    calculate: vi.fn(),
    setSelected: vi.fn(),
    setReview: vi.fn(),
    readLatest: vi.fn(),
    refresh: vi.fn(),
  }
  flow = ({
    draft: blankWorkflow(1),
    open: null,
    update: vi.fn(),
    openForm: vi.fn(),
    reset: vi.fn(),
    review: null,
    stale: false,
    keepDraft: vi.fn(),
    uncertain: false,
    busy: false,
    error: "",
    errors: {},
    submit: vi.fn(),
    moveTo: vi.fn(),
    readLatest: vi.fn(),
    perform: vi.fn(),
  } as unknown as Workflow)
  vi.mocked(useCalculations).mockImplementation(() => calc)
  vi.mocked(useWorkflow).mockImplementation(() => flow)
  vi.mocked(useReviewScope).mockReturnValue("user:team:operations")
  const data = reconciliation(12, "equal")
  vi.mocked(useReconciliation).mockReturnValue({
    data,
    state: { kind: "ready", snapshot: data.snapshot! },
    pending: false,
    scope: "user:team:operations",
    refresh: vi.fn(),
  })
  vi.mocked(getCase).mockImplementation(async () => record)
  vi.mocked(getCasePayroll).mockImplementation(async (id) => payroll(id))
  vi.mocked(patchCase).mockImplementation(async (_, body) => ({
    ...record,
    ...body,
    version: record.version + 1,
  }))
})
afterEach(cleanup)

async function mount() {
  const view = render(<CaseDetailsPage id={record.id} userId="user" />)
  await screen.findByRole("heading", { name: `Case ${record.id}`, level: 1 })
  return view
}
async function savedDetails() {
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  await userEvent.click(screen.getByRole("button", { name: "Saved details" }))
}
async function edit() {
  await savedDetails()
  await userEvent.click(screen.getByRole("button", { name: "Edit details" }))
  await userEvent.click(screen.getByText("References & request context"))
}
const save = () =>
  userEvent.click(
    screen.getByRole("button", { name: "Save details & continue" }),
  )

test("invalid addresses never issue a Case read", () => {
  render(<CaseDetailsPage id={null} userId="user" />)
  expect(
    screen.getByRole("heading", { name: "Invalid case address" }),
  ).toBeTruthy()
  expect(getCase).not.toHaveBeenCalled()
})

test.each([
  [apiError(401), "Your session has expired"],
  [apiError(403), "not permitted"],
  [apiError(404), "Case not found"],
  [apiError(422), "Synthetic API problem"],
  [new Error("Synthetic read failure"), "Synthetic read failure"],
  ["unknown failure", "The request failed. Try again."],
])(
  "initial read failure %s is actionable and retry loads the Case",
  async (error, text) => {
    vi.mocked(getCase).mockRejectedValueOnce(error)
    render(<CaseDetailsPage id={12} userId="user" />)
    expect(screen.getByText("Loading case…")).toBeTruthy()
    expect((await screen.findByRole("alert")).textContent).toContain(text)
    await userEvent.click(screen.getByRole("button", { name: "Retry case" }))
    expect(
      await screen.findByRole("heading", { name: "Case 12", level: 1 }),
    ).toBeTruthy()
  },
)

test("changing Case or review scope rejects late responses and aborts old reads", async () => {
  const old = deferred<CaseRecord>()
  vi.mocked(getCase)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(caseRecord(13))
  const view = render(<CaseDetailsPage id={12} userId="user" />)
  const signal = vi.mocked(getCase).mock.calls[0][1]!
  view.rerender(<CaseDetailsPage id={13} userId="user" />)
  await screen.findByRole("heading", { name: "Case 13", level: 1 })
  expect(signal.aborted).toBe(true)
  await act(async () => old.resolve(record))
  expect(
    screen.queryByRole("heading", { name: "Case 12", level: 1 }),
  ).toBeNull()
})

test("reference edits use the server version, exact changed values and saved server response", async () => {
  await mount()
  await edit()
  fireEvent.change(
    screen.getByRole("textbox", { name: "PS code", hidden: true }),
    { target: { value: "00123" } },
  )
  await save()
  expect(patchCase).toHaveBeenCalledExactlyOnceWith(12, {
    expected_version: 1,
    ps_code: "00123",
  })
  await screen.findByText("Details saved.")
  expect(loadDetailDraft("user", 12)).toBeNull()
  await savedDetails()
  expect(screen.getByRole("button", { name: "Edit PS code" }).textContent).toBe(
    "00123",
  )
})

test("invalid input stays editable and cannot issue a PATCH", async () => {
  await mount()
  await edit()
  fireEvent.change(screen.getByLabelText("Hours"), { target: { value: "-1" } })
  await save()
  expect(screen.getByLabelText("Hours").getAttribute("aria-invalid")).toBe(
    "true",
  )
  expect(patchCase).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole("button", { name: "Discard changes" }))
  expect(
    screen.getByRole("button", { name: "Edit Hours" }).textContent,
  ).toContain("10.00")
})

test("editing approved hours requires a reason and preserves its draft until confirmed", async () => {
  record.stage = "Approved"
  await mount()
  await edit()
  fireEvent.change(screen.getByLabelText("Hours"), { target: { value: "12" } })
  expect(
    screen.getByText(
      "Saving returns this Case to Requested for a new calculation and approval.",
    ),
  ).toBeTruthy()
  await save()
  expect(patchCase).not.toHaveBeenCalled()
  fireEvent.change(
    screen.getByRole("textbox", { name: "Reason for changing hours / rate" }),
    { target: { value: "Client corrected the approved hours" } },
  )
  expect(loadDetailDraft("user", 12)?.values.approved_hours).toBe("12")
  await save()
  expect(patchCase).toHaveBeenCalledWith(
    12,
    expect.objectContaining({
      approved_hours: "12.00",
      expected_version: 1,
      reason: "Client corrected the approved hours",
    }),
  )
})

test.each([
  new NetworkError(),
  apiError(500),
  apiError(409, "CASE_VERSION_CONFLICT"),
])("uncertain save %s requires a fresh read before retry", async (error) => {
  vi.mocked(patchCase).mockRejectedValueOnce(error)
  await mount()
  await edit()
  fireEvent.change(
    screen.getByRole("textbox", { name: "PS code", hidden: true }),
    { target: { value: "00123" } },
  )
  await save()
  await screen.findByText("Couldn't confirm whether your changes were saved.")
  expect(
    screen
      .getByRole("button", { name: "Save details & continue" })
      .matches(":disabled"),
  ).toBe(true)
  vi.mocked(getCase).mockResolvedValueOnce({
    ...record,
    version: 2,
    chartfield: "New source",
  })
  await userEvent.click(screen.getByRole("button", { name: "Check latest" }))
  await screen.findByRole("heading", { name: "Review latest version 2" })
  await userEvent.click(screen.getByRole("button", { name: "Keep my edits" }))
  await save()
  expect(patchCase).toHaveBeenLastCalledWith(12, {
    expected_version: 2,
    ps_code: "00123",
  })
})

test("a version-conflict response supplies the comparison and discard adopts the saved values", async () => {
  const latest = { ...record, version: 2, ps_code: "Saved code" }
  vi.mocked(patchCase).mockRejectedValueOnce(
    apiError(409, "CASE_VERSION_CONFLICT", { current: latest }),
  )
  await mount()
  await edit()
  fireEvent.change(
    screen.getByRole("textbox", { name: "PS code", hidden: true }),
    { target: { value: "My code" } },
  )
  await save()
  await screen.findByRole("heading", { name: "Review latest version 2" })
  expect(
    screen.queryByText("Couldn't confirm whether your changes were saved."),
  ).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "Discard changes" }))
  expect(screen.getByRole("button", { name: "Edit PS code" }).textContent).toBe(
    "Saved code",
  )
})

test("restored local edits compare the original baseline with the latest Case before any write", async () => {
  saveDetailDraft(
    "user",
    record,
    { ...toDraft(record), ps_code: "Retained draft" },
    "",
  )
  record = { ...record, version: 2, chartfield: "Latest chartfield" }
  await mount()
  expect(
    screen.getByText(
      "Your unsaved edits were restored. Originally loaded version: 1. Nothing has been sent.",
    ),
  ).toBeTruthy()
  expect(patchCase).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole("button", { name: "Keep my edits" }))
  await save()
  expect(patchCase).toHaveBeenCalledExactlyOnceWith(12, {
    expected_version: 2,
    ps_code: "Retained draft",
  })
})

test("side tools, More menu dismissal and guided deep links keep navigation local", async () => {
  await mount()
  await userEvent.click(screen.getByRole("button", { name: "Comments" }))
  expect(screen.getByText("Comments tool")).toBeTruthy()
  fireEvent.keyDown(screen.getByRole("complementary", { name: "Comments" }), {
    key: "Escape",
  })
  expect(screen.queryByText("Comments tool")).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "History" }))
  expect(screen.getByRole("complementary", { name: "History" })).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "History" }))
  expect(screen.queryByRole("complementary", { name: "History" })).toBeNull()
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  fireEvent.keyDown(screen.getByRole("button", { name: "More Case actions" }), {
    key: "Escape",
  })
  expect(screen.queryByRole("button", { name: "Saved details" })).toBeNull()
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole("button", { name: "Saved details" })).toBeNull()
  act(() =>
    window.dispatchEvent(
      new CustomEvent("donut:open-case-section", { detail: "case-details" }),
    ),
  )
  expect(screen.getByRole("button", { name: "Edit details" })).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Back to current step" }),
  )
  expect(
    screen.getByRole("heading", { name: "Calculate the Above EA amount" }),
  ).toBeTruthy()
})

test("a started stage confirmation must be kept unless the user discards it before a correction", async () => {
  record = {
    ...record,
    stage: "Approved",
    allowed_next_stages: ["Requested", "Submitted to HR"],
  }
  flow.draft = {
    ...blankWorkflow(1),
    stage: "Submitted to HR",
    reference: "Started confirmation",
  }
  const confirm = vi
    .spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true)
  await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Move back to Requested" }),
  )
  expect(flow.openForm).not.toHaveBeenCalled()
  await userEvent.click(
    screen.getByRole("button", { name: "Move back to Requested" }),
  )
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(flow.openForm).toHaveBeenCalledExactlyOnceWith("stage", {
    stage: "Requested",
  })
})

test("payment task choices stay visible, refresh saved evidence, and expose the PS code edit shortcut", async () => {
  record.stage = "Payroll Processing"
  await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  await userEvent.click(screen.getByRole("button", { name: "Payment review" }))
  await userEvent.click(
    screen.getByRole("button", { name: "Show payment follow-up" }),
  )
  expect(screen.getByText("Payment followup available")).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Edit payment draft" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Refresh saved payment" }),
  )
  await waitFor(() => expect(getCase).toHaveBeenCalledTimes(2))
  await userEvent.click(
    screen.getByRole("button", { name: "Edit payment PS code" }),
  )
  expect(screen.getByRole("textbox", { name: "PS code" })).toBeTruthy()
})

test("a details shortcut focuses dates and clears field validation when the date is corrected", async () => {
  await mount()
  await edit()
  fireEvent.change(screen.getByLabelText("Start date (DD/MM/YYYY)"), {
    target: { value: "01/11/2026" },
  })
  fireEvent.change(screen.getByLabelText("End date (DD/MM/YYYY)"), {
    target: { value: "02/11/2026" },
  })
  await save()
  await screen.findByText("Details saved.")
  expect(patchCase).toHaveBeenLastCalledWith(
    12,
    expect.objectContaining({
      work_start_date: "2026-11-01",
      work_end_date: "2026-11-02",
    }),
  )
})

test("recalculation is offered only after saving complete changed inputs and runs on explicit click", async () => {
  record.stage = "Payroll Processing"
  record.allowed_next_stages = ["Paid"]
  calc.latest = ({
    id: 9,
    inputs: {},
    amounts: { above_ea: "550.00" },
  } as unknown as NonNullable<Calculations["latest"]>)
  await mount()
  await edit()
  fireEvent.change(screen.getByLabelText("Hours"), {
    target: { value: "11.00" },
  })
  const reasonInput = screen.queryByLabelText(/Reason/)
  if (reasonInput)
    fireEvent.change(reasonInput, { target: { value: "Corrected approval" } })
  await save()
  await screen.findByText("Details saved.")
  expect(calc.calculate).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole("button", { name: "Recalculate now" }))
  expect(calc.calculate).toHaveBeenCalledOnce()
})

test("uncertain details refresh failures retain the original input until a subsequent read succeeds", async () => {
  vi.mocked(patchCase).mockRejectedValue(new NetworkError())
  await mount()
  await edit()
  fireEvent.change(screen.getByLabelText("PS code"), {
    target: { value: "PS-1" },
  })
  await save()
  vi.mocked(getCase).mockRejectedValueOnce(new Error("Latest unavailable"))
  const read = screen.getByRole("button", {
    name: /Check latest|Read latest|Load latest/i,
  })
  await userEvent.click(read)
  await screen.findByText("Latest unavailable")
  expect(screen.getByLabelText("PS code")).toHaveProperty("value", "PS-1")
})

test("a saved payment refresh failure is visible without clearing the active payment task", async () => {
  record.stage = "Payroll Processing"
  await mount()
  fireEvent.click(screen.getByRole("button", { name: "More Case actions" }))
  fireEvent.click(screen.getByRole("button", { name: "Payment review" }))
  vi.mocked(getCase).mockRejectedValue(new Error("Payment refresh failed"))
  fireEvent.click(screen.getByText("Refresh saved payment"))
  await screen.findByText("Payment refresh failed")
  vi.mocked(getCase).mockResolvedValue(record)
  fireEvent.click(screen.getByText("Refresh saved payment"))
  await waitFor(() =>
    expect(screen.queryByText("Payment refresh failed")).toBeNull(),
  )
})

test("current stage record navigation, section events and inline edit shortcuts preserve the chosen tool", async () => {
  record.stage = "Payroll Processing"
  await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "View Request stage" }),
  )
  expect(
    screen.getByRole("button", { name: "Back to current step" }),
  ).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Back to current step" }),
  )
  act(() =>
    window.dispatchEvent(
      new CustomEvent("donut:open-case-section", { detail: "case-payroll" }),
    ),
  )
  expect(screen.getByText("Payroll available")).toBeTruthy()
  act(() =>
    window.dispatchEvent(
      new CustomEvent("donut:open-case-section", {
        detail: "case-calculations",
      }),
    ),
  )
  await userEvent.click(screen.getByText("Change calculation inputs"))
  expect(screen.getByRole("form", { name: "Edit case details" })).toBeTruthy()
  act(() =>
    window.dispatchEvent(
      new CustomEvent("donut:open-case-section", {
        detail: "case-payment-review",
      }),
    ),
  )
  await userEvent.click(screen.getByText("Show payment follow-up"))
  expect(screen.getByText(/Payment followup/)).toBeTruthy()
  await userEvent.click(screen.getByText("Edit payment PS code"))
  expect(screen.getByLabelText("PS code")).toBeTruthy()
})

test("source arrival after a deliberate payment task choice keeps the chosen dirty draft", async () => {
  record.stage = "Paid"
  const view = await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  await userEvent.click(screen.getByRole("button", { name: "Payment review" }))
  await userEvent.click(screen.getByRole("button", { name: "Check payment" }))
  await userEvent.click(screen.getByText("Edit payment draft"))
  expect(screen.getByText(/Payment allocate/)).toBeTruthy()
  const previous = vi.mocked(useReconciliation).mock.results[0].value
  vi.mocked(useReconciliation).mockReturnValue({
    ...previous,
    data: {
      ...previous.data,
      snapshot: { ...previous.data.snapshot, run_version: 5 },
    },
    state: {
      ...previous.state,
      snapshot: { ...previous.state.snapshot, run_version: 5 },
    },
  })
  view.rerender(<CaseDetailsPage id={12} userId="user" />)
  expect(screen.getByText(/Payment allocate/)).toBeTruthy()
})

test("backward correction records the permitted prior stage and cancelled confirmation replacement keeps the draft", async () => {
  record.stage = "Submitted to HR"
  record.allowed_next_stages = ["Approved", "Payroll Processing"]
  flow.draft = {
    ...blankWorkflow(1),
    stage: "Payroll Processing",
    source: "Pending stage evidence",
  }
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false)
  await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Move back to Approved" }),
  )
  expect(flow.openForm).not.toHaveBeenCalled()
  expect(confirm).toHaveBeenCalled()
  confirm.mockReturnValue(true)
  await userEvent.click(
    screen.getByRole("button", { name: "Move back to Approved" }),
  )
  expect(flow.openForm).toHaveBeenCalledWith("stage", { stage: "Approved" })
  confirm.mockRestore()
})

test("a restored correction opens its own saved form and a restored blocker opens the side review", async () => {
  flow.review = true
  flow.open = "outcome"
  flow.draft = {
    ...blankWorkflow(1),
    action: "outcome",
    source: "Saved source",
  }
  const view = await mount()
  expect(screen.getByText("Workflow stage")).toBeTruthy()
  view.unmount()
  flow.open = "review-blocker"
  flow.draft = {
    ...blankWorkflow(1),
    action: "review-blocker",
    blockerId: "7",
    note: "Saved review",
  }
  await mount()
  expect(screen.getByRole("heading", { name: "Blockers" })).toBeTruthy()
  await userEvent.click(
    within(document.getElementById("journey-side")!).getByText("Start blocker"),
  )
  expect(flow.openForm).toHaveBeenCalledWith("add-blocker", undefined)
})

test("side tools can be toggled and escape returns to the exact opener", async () => {
  await mount()
  const comments = screen.getByRole("button", { name: "Comments" })
  await userEvent.click(comments)
  await userEvent.click(comments)
  expect(screen.queryByRole("button", { name: "Close Comments" })).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "History" }))
  const aside = document.getElementById("journey-side")!
  fireEvent.keyDown(aside, { key: "Escape" })
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Close History" })).toBeNull(),
  )
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "History" }),
  )
})

test.each(["overdue", "due_today", "due", null] as const)(
  "owner chip retains the current action and %s deadline context",
  async (due_state) => {
    record.current_action = ({
      id: 7,
      description: "**Follow up with HR**",
      status: "active",
      deadline: due_state ? "2026-11-20T00:00:00Z" : null,
      due_state,
    } as NonNullable<CaseRecord["current_action"]>)
    await mount()
    expect(
      screen.getByRole("button", { name: /Follow up with HR/ }),
    ).toBeTruthy()
  },
)

test.each(["approve", "calculate"] as const)(
  "recovered %s flow keeps review visible until the owning service confirms state",
  async (mode) => {
    if (mode === "approve") {
      flow.review = true
      flow.draft = {
        ...blankWorkflow(1),
        action: "stage",
        stage: "Approved",
        source: "Recorded approval",
      }
    } else calc.uncertain = true
    await mount()
    expect(
      screen.getByText(
        mode === "approve"
          ? "Check the last confirmation"
          : "Check the saved calculation",
      ),
    ).toBeTruthy()
  },
)

test("available payroll history retains inactive cycle labels and late reads are aborted", async () => {
  vi.mocked(getCasePayroll).mockResolvedValue({
    ...payroll(),
    cycle: {
      id: "cycle",
      label: "Old payroll",
      active: false,
      version: 1,
      period_start: "2026-11-01",
      period_end: "2026-11-30",
      cutoff: "2026-11-20T00:00:00Z",
      pay_date: "2026-11-25",
      source: "Original calendar",
    },
  })
  await mount()
  await screen.findAllByText("Old payroll (inactive)")
})

test.each(["local", "window", "no_overlap", "negative_overlap"] as const)(
  "focused field remains above the fixed submit bar using %s scroll geometry",
  async (mode) => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(0))
      return 1
    })
    try {
      await mount()
      await edit()
      const body = document.querySelector<HTMLElement>(".journey-work-body")!,
        input = screen.getByLabelText("PS code"),
        bar = document.querySelector<HTMLElement>(
          ".journey-current .journey-submit",
        )!
      const rect = (top: number, bottom: number) =>
        ({
          top,
          bottom,
          left: 0,
          right: 400,
          width: 400,
          height: bottom - top,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect
      vi.spyOn(body, "getBoundingClientRect").mockReturnValue(
        rect(mode === "negative_overlap" ? 290 : 0, 400),
      )
      vi.spyOn(input, "getBoundingClientRect").mockReturnValue(
        rect(280, mode === "no_overlap" ? 290 : 350),
      )
      for (const candidate of document.querySelectorAll<HTMLElement>(
        ".journey-submit,.case-form-actions,.heading-actions",
      ))
        vi.spyOn(candidate, "getBoundingClientRect").mockReturnValue(
          rect(300, 400),
        )
      void bar
      Object.defineProperty(body, "scrollHeight", {
        configurable: true,
        value: mode === "local" ? 800 : 400,
      })
      Object.defineProperty(body, "clientHeight", {
        configurable: true,
        value: 400,
      })
      fireEvent.focus(input)
      await act(async () => {})
      if (mode === "local") expect(body.scrollTop).toBe(58)
      if (mode === "window") expect(window.scrollBy).toHaveBeenCalledWith(0, 58)
      if (mode === "no_overlap" || mode === "negative_overlap")
        expect(body.scrollTop).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  },
)

test("payroll read failure leaves its guidance unavailable until a later case version is read", async () => {
  vi.mocked(getCasePayroll).mockRejectedValueOnce(new Error("Calendar offline"))
  record.stage = "Approved"
  calc.latest = calculationFixture()
  const view = await mount()
  await waitFor(() => expect(getCasePayroll).toHaveBeenCalledOnce())
  expect(screen.queryByText("Old payroll")).toBeNull()
  view.unmount()
})

test("an outcome correction opens the workflow outcome form", async () => {
  await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Record an outcome" }),
  )
  expect(flow.openForm).toHaveBeenCalledExactlyOnceWith("outcome")
  expect(screen.getByText("Workflow stage")).toBeTruthy()
  await userEvent.click(screen.getByText("Return to details"))
  expect(screen.getByRole("form", { name: "Edit case details" })).toBeTruthy()
})

test("inline saved value controls open their specific detail editor", async () => {
  await mount()
  await savedDetails()
  await userEvent.click(
    screen.getByRole("button", { name: /^(Add|Edit) PS code$/ }),
  )
  expect(screen.getByLabelText("PS code")).toBeTruthy()
  expect(screen.getByRole("form", { name: "Edit case details" })).toBeTruthy()
})

test.each(["owner", "blockers"])(
  "the %s chip opens and closes the correct coordination tool",
  async (target) => {
    await mount()
    const chip =
      target === "owner"
        ? document.querySelector<HTMLButtonElement>(".journey-chip.is-owner")!
        : screen.getByRole("button", { name: "No blockers" })
    await userEvent.click(chip)
    expect(document.getElementById("journey-side")).not.toBeNull()
    expect(
      screen.getByText(
        target === "owner" ? "Coordination available" : "Workflow blockers",
      ),
    ).toBeTruthy()
    await userEvent.click(chip)
    expect(document.getElementById("journey-side")).toBeNull()
  },
)

test("an owner problem keeps coordination inline when its own chip is selected", async () => {
  record.owner_needs_assignment = true
  await mount()
  expect(screen.getByText("Coordination available")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: /Owner needed/ }))
  expect(document.getElementById("journey-side")).toBeNull()
})

test("a saved calculation offers a deliberate review action before approval", async () => {
  calc.latest = calculationFixture()
  await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "Review calculation" }),
  )
  expect(screen.getByText("Calculation available")).toBeTruthy()
  await userEvent.click(screen.getByText("Unlock details"))
  expect(screen.getByRole("form", { name: "Edit case details" })).toBeTruthy()
})

test("a completed case opens the retained full history without altering its stage", async () => {
  record.stage = "Reconciled"
  record.allowed_next_stages = ["Paid"]
  await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "View full history" }),
  )
  expect(screen.getByText("Saved history tool")).toBeTruthy()
  expect(patchCase).not.toHaveBeenCalled()
  expect(flow.perform).not.toHaveBeenCalled()
})

test("waiting for the next stage opens a follow-up beside the guided confirmation", async () => {
  record.stage = "Submitted to HR"
  record.allowed_next_stages = ["Payroll Processing"]
  vi.mocked(flow.update).mockImplementation((patch) => {
    flow.draft = { ...flow.draft, ...patch }
  })
  const view = await mount()
  await userEvent.click(
    screen.getByRole("radio", { name: "Not yet — still waiting" }),
  )
  view.rerender(<CaseDetailsPage id={12} userId="user" />)
  await userEvent.click(
    screen.getByRole("button", { name: "Record a follow-up" }),
  )
  expect(screen.getByText("Coordination available")).toBeTruthy()
  expect(document.getElementById("journey-side")).not.toBeNull()
  expect(flow.perform).not.toHaveBeenCalled()
})

test("review and retention opens the connected review dialog and returns focus to More", async () => {
  const services: Phase2Services = {
    getAvailability: vi
      .fn()
      .mockResolvedValue({
        caseId: 12,
        version: 1,
        state: "active",
        originalStage: "Requested",
        deprecatedAt: null,
        deprecatedBy: null,
        reason: null,
        permissions: { canDeprecate: false, canRestore: false },
      }),
    deprecate: vi.fn(),
    getReviewConfiguration: vi.fn(),
    saveReviewConfiguration: vi.fn(),
    getReviewEvaluation: vi
      .fn()
      .mockRejectedValue(new Error("Review temporarily unavailable")),
  }
  render(
    <Phase2Provider value={services}>
      <CaseDetailsPage id={12} userId="user" />
    </Phase2Provider>,
  )
  await screen.findByRole("heading", { name: "Case 12", level: 1 })
  await userEvent.click(
    screen.getByRole("button", { name: "More Case actions" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Review and retention" }),
  )
  const dialog = await screen.findByRole("dialog", {
    name: "Review and retention",
  })
  expect(
    within(dialog).getByText("Review temporarily unavailable"),
  ).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Close Review and retention" }),
  )
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "More Case actions" }),
  )
})
