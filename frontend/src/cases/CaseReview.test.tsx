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
import userEvent from "@testing-library/user-event"
import { getCase } from "../api/caseDetails.ts"
import { getReconciliation } from "../api/reconciliation.ts"
import { caseRecord, reconciliation, deferred } from "../test/fixtures.ts"
import CaseReview from "./CaseReview.tsx"
vi.mock("../api/caseDetails.ts", () => ({ getCase: vi.fn() }))
vi.mock("../api/reconciliation.ts", () => ({ getReconciliation: vi.fn() }))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
beforeEach(() => {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    ...new Intl.DateTimeFormat().resolvedOptions(),
    timeZone: "Australia/Sydney",
  })
  vi.mocked(getCase).mockImplementation(async (id) => caseRecord(id))
  vi.mocked(getReconciliation).mockImplementation(async (id) =>
    reconciliation(id),
  )
})

test("keeps saved variance, follow-up and sourced due date visible independently", async () => {
  const record = caseRecord()
  record.current_action = {
    id: 1,
    case_id: 12,
    description: "Contact finance",
    deadline: "2026-10-21",
    deadline_source: "Client email",
    status: "active",
    due_state: "due_today",
    due_evaluation: {
      evaluated_on: "2026-10-21",
      timezone: "Australia/Sydney",
      rule_version: "v1",
    },
    responsible_user_id: "owner",
    responsible_display_name: "Case owner",
    responsible_active: true,
    case_version: 1,
  }
  vi.mocked(getCase).mockResolvedValue(record)
  const data = reconciliation()
  data.investigation.entries = [
    {
      id: "entry",
      submission_id: "sub",
      run_id: data.snapshot!.run_id,
      run_version: 2,
      status: "awaiting_finance",
      note: "Sent query",
      finance_contact: "Payroll",
      evidence_reference: "Email",
      actor_name: "Ops",
      recorded_at: "2026-10-20T00:00:00Z",
    },
  ]
  vi.mocked(getReconciliation).mockResolvedValue(data)
  render(<CaseReview summary={record} regionId="review-12" />)
  await screen.findByText("$400.00")
  expect(screen.getByText("−$10.00")).toBeTruthy()
  expect(screen.getByText("Due today")).toBeTruthy()
  expect(screen.getByText("Source: Client email")).toBeTruthy()
  expect(
    screen.getByText(/Finance follow-up: Awaiting finance feedback/),
  ).toBeTruthy()
  expect(
    screen.getByRole("link", { name: "Open case" }).getAttribute("href"),
  ).toBe("/cases/12")
  expect(screen.queryByRole("textbox")).toBeNull()
  expect(record.stage).toBe("Approved")
})

test.each(["unknown", "partial", "ambiguous", "basis"] as const)(
  "%s evidence does not display a definitive variance",
  async (scenario) => {
    vi.mocked(getReconciliation).mockResolvedValue(reconciliation(12, scenario))
    render(<CaseReview summary={caseRecord()} regionId="review" />)
    await screen.findByText(/Saved Above EA comparison/)
    expect(screen.queryByText("−$10.00")).toBeNull()
    expect(screen.queryByText("Amounts match")).toBeNull()
    expect(screen.getAllByText("Not available").length).toBeGreaterThan(0)
  },
)

test("a comparison outage is visible and retry reads the same Case", async () => {
  vi.mocked(getReconciliation)
    .mockRejectedValueOnce(new Error("Synthetic outage"))
    .mockResolvedValue(reconciliation())
  render(<CaseReview summary={caseRecord()} regionId="review" />)
  await screen.findByText(/Synthetic outage/)
  await userEvent.click(
    screen.getByRole("button", { name: "Retry comparison" }),
  )
  await screen.findByText("−$10.00")
  expect(getReconciliation).toHaveBeenLastCalledWith(
    12,
    expect.any(AbortSignal),
  )
})

test("late A responses cannot appear under B", async () => {
  const first = deferred<ReturnType<typeof caseRecord>>()
  const payment = deferred<ReturnType<typeof reconciliation>>()
  vi.mocked(getCase).mockImplementation((id) =>
    id === 12 ? first.promise : Promise.resolve(caseRecord(id)),
  )
  vi.mocked(getReconciliation).mockImplementation((id) =>
    id === 12 ? payment.promise : Promise.resolve(reconciliation(id, "equal")),
  )
  const view = render(<CaseReview summary={caseRecord()} regionId="review" />)
  view.rerender(<CaseReview summary={caseRecord(13)} regionId="review" />)
  await screen.findByText("Description 13")
  await act(async () => {
    first.resolve(caseRecord())
    payment.resolve(reconciliation())
  })
  expect(screen.queryByText("Description 12")).toBeNull()
  expect(screen.queryByText("−$10.00")).toBeNull()
  expect(screen.getByText("Amounts match")).toBeTruthy()
})

test("refreshes server due evaluation after Sydney midnight without deriving risk locally", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
  vi.setSystemTime(new Date("2026-10-20T12:59:59Z"))
  render(<CaseReview summary={caseRecord()} regionId="review" />)
  await waitFor(() => expect(getCase).toHaveBeenCalledTimes(1))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000)
  })
  expect(getCase).toHaveBeenCalledTimes(2)
  vi.useRealTimers()
})

test("shows a minute-precise local deadline while keeping full references on demand", async () => {
  const record = caseRecord()
  record.current_action = {
    id: 1,
    case_id: 12,
    description: "Check the signed evidence",
    deadline: "2026-10-23T03:10:00Z",
    deadline_source: "Synthetic demo schedule",
    status: "active",
    due_state: "due_today",
    due_evaluation: {
      evaluated_on: "2026-10-23",
      evaluated_at: "2026-10-23T03:00:00Z",
      timezone: "Australia/Sydney",
      rule_version: "due-v2-minute",
    },
    responsible_user_id: "owner",
    responsible_display_name: "Case owner",
    responsible_active: true,
    case_version: 1,
  }
  vi.mocked(getCase).mockResolvedValue(record)
  render(<CaseReview summary={record} regionId="preview" />)
  await screen.findByText("Check the signed evidence")
  expect(screen.getByText("23 Oct 2026, 14:10")).toBeTruthy()
  const context = screen
    .getByText("Case description & references")
    .closest("details")!
  expect(context.open).toBe(false)
  await userEvent.click(screen.getByText("Case description & references"))
  expect(context.open).toBe(true)
  expect(screen.getByText(record.payment_id)).toBeTruthy()
  expect(
    screen.getByRole("link", { name: "Open case" }).getAttribute("href"),
  ).toBe("/cases/12")
})

test("qualifies a Sydney business-day status beside a viewer-local deadline", async () => {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    ...new Intl.DateTimeFormat().resolvedOptions(),
    timeZone: "America/Los_Angeles",
  })
  const record = caseRecord()
  record.current_action = {
    id: 1,
    case_id: 12,
    description: "Check signed evidence",
    deadline: "2026-10-23T03:10:00Z",
    deadline_source: "Follow-up email",
    status: "active",
    due_state: "due_today",
    due_evaluation: {
      evaluated_on: "2026-10-23",
      evaluated_at: "2026-10-23T03:00:00Z",
      timezone: "Australia/Sydney",
      rule_version: "due-v2-minute",
    },
    responsible_user_id: "owner",
    responsible_display_name: "Case owner",
    responsible_active: true,
    case_version: 1,
  }
  vi.mocked(getCase).mockResolvedValue(record)
  render(<CaseReview summary={record} regionId="preview" />)
  await screen.findByText("Check signed evidence")
  expect(screen.getByText("Due today (Sydney)")).toBeTruthy()
  expect(screen.getByText("22 Oct 2026, 20:10")).toBeTruthy()
  expect(screen.queryByText("Due today")).toBeNull()
})

test("historical acceptance does not claim supervisor approval of the current result", async () => {
  const data = reconciliation()
  data.snapshot!.difference_reviewed = false
  data.investigation.entries = [
    {
      id: "old",
      submission_id: "old",
      run_id: "old-run",
      run_version: 1,
      status: "accepted_difference",
      note: "Earlier review",
      evidence_reference: "Email",
      finance_contact: "",
      actor_name: "Operations",
      recorded_at: "2026-10-20T00:00:00Z",
    },
  ]
  vi.mocked(getReconciliation).mockResolvedValue(data)
  render(<CaseReview summary={caseRecord()} regionId="preview" />)
  await screen.findByText(
    /Earlier Operations acceptance.*Supervisor approval required/,
  )
  expect(screen.queryByText(/Difference approved; amount retained/)).toBeNull()
  expect(screen.getByText("−$10.00")).toBeTruthy()
})

test.each([new Error("Case offline"), null])(
  "a failed case read keeps the open link and retries the same record: %s",
  async (cause) => {
    vi.mocked(getCase)
      .mockRejectedValueOnce(cause)
      .mockResolvedValueOnce(caseRecord())
    render(<CaseReview summary={caseRecord()} regionId="review" />)
    await screen.findByText(
      cause instanceof Error ? cause.message : "The case could not be loaded.",
    )
    expect(
      screen.getByRole("link", { name: "Open case" }).getAttribute("href"),
    ).toBe("/cases/12")
    await userEvent.click(screen.getByRole("button", { name: "Retry" }))
    await screen.findByText("Description 12")
    expect(getCase).toHaveBeenCalledTimes(2)
  },
)

test("a late rejection from the old case cannot replace the next summary", async () => {
  const stale = deferred<ReturnType<typeof caseRecord>>()
  vi.mocked(getCase)
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce(caseRecord(13))
  const view = render(<CaseReview summary={caseRecord()} regionId="review" />)
  view.rerender(<CaseReview summary={caseRecord(13)} regionId="review" />)
  await screen.findByText("Description 13")
  await act(async () => stale.reject(new Error("Old failure")))
  expect(screen.queryByText("Old failure")).toBeNull()
})

test("visibility within the same minute does not reread; a later minute refreshes the server", async () => {
  vi.useFakeTimers({ toFake: ["Date"] })
  try {
    vi.setSystemTime(new Date("2026-11-13T01:00:01Z"))
    render(<CaseReview summary={caseRecord()} regionId="review" />)
    await screen.findByText("Description 12")
    fireEvent(document, new Event("visibilitychange"))
    expect(getCase).toHaveBeenCalledTimes(1)
    vi.setSystemTime(new Date("2026-11-13T01:01:01Z"))
    fireEvent(document, new Event("visibilitychange"))
    await waitFor(() => expect(getCase).toHaveBeenCalledTimes(2))
  } finally {
    vi.useRealTimers()
  }
})

test("unknown unqualified variance remains explicitly unknown and references are retained", async () => {
  const record = {
    ...caseRecord(),
    current_action: undefined,
    import_reference: "IMPORT-1",
    business_reference: "BUSINESS-1",
  }
  const data = reconciliation(12, "unknown")
  data.snapshot!.findings = []
  data.snapshot!.expected.calculation_version = null
  vi.mocked(getCase).mockResolvedValue(record)
  vi.mocked(getReconciliation).mockResolvedValue(data)
  render(
    <CaseReview
      summary={record}
      regionId="review"
      attention={<p>Server attention</p>}
    />,
  )
  await screen.findByText(
    "Payment difference is not established by the available evidence.",
  )
  expect(screen.getByText("Action information unavailable")).toBeTruthy()
  expect(screen.getByText(/saved calculation vunknown/)).toBeTruthy()
  expect(screen.getByText("IMPORT-1")).toBeTruthy()
  expect(screen.getByText("BUSINESS-1")).toBeTruthy()
  expect(screen.getByText("Server attention")).toBeTruthy()
})

test("approved difference and pending review remain separate from the case summary attention display", async () => {
  const record = { ...caseRecord(), current_action: null }
  const data = reconciliation()
  data.snapshot!.difference_reviewed = true
  data.investigation.entries = [
    {
      id: "pending",
      submission_id: "pending",
      run_id: data.snapshot!.run_id,
      run_version: 2,
      status: "pending_review",
      note: "Review this",
      finance_contact: "",
      evidence_reference: "Email",
      actor_name: "Ops",
      recorded_at: "2026-10-20T00:00:00Z",
    },
  ]
  vi.mocked(getCase).mockResolvedValue(record)
  vi.mocked(getReconciliation).mockResolvedValue(data)
  render(<CaseReview summary={record} regionId="review" showReasons={false} />)
  await screen.findByText(/Difference approved; amount retained/)
  expect(screen.getByText("No current action")).toBeTruthy()
  expect(screen.queryByRole("heading", { name: "Needs attention" })).toBeNull()
  expect(screen.getByText("−$10.00")).toBeTruthy()
})

test('shows an open source finding alongside the monetary difference', async () => {
  const data = reconciliation()
  data.snapshot!.findings = [{ id: 'SOURCE_MISSING', title: 'Retained payslip needs review', explanation: 'Check the original source', state: 'open', blocking: true, source_row_ids: [] }]
  vi.mocked(getReconciliation).mockResolvedValue(data)
  render(<CaseReview summary={caseRecord()} regionId="finding-review" />)
  await screen.findByText('Retained payslip needs review')
  expect(screen.getByText('−$10.00')).toBeTruthy()
})
