// @vitest-environment jsdom
import { useState } from "react"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import CasePayrollPanel from "./CasePayrollPanel.tsx"
import {
  getCase,
  getCaseHistory,
  type CaseRecord,
  type HistoryEvent,
} from "../api/caseDetails.ts"
import {
  getCasePayroll,
  getPayrollCycles,
  selectPayrollCycle,
  type CasePayroll,
  type Cycle,
} from "../api/payroll.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import { ApiError } from "../api/http.ts"
import { caseRecord, deferred } from "../test/fixtures.ts"
vi.mock("../api/payroll.ts", () => ({
  getCasePayroll: vi.fn(),
  getPayrollCycles: vi.fn(),
  selectPayrollCycle: vi.fn(),
}))
vi.mock("../api/caseDetails.ts", () => ({
  getCase: vi.fn(),
  getCaseHistory: vi.fn(),
}))
vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    disabled,
  }: {
    label: string
    value: string
    onChange: (s: string) => void
    disabled?: boolean
  }) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  ),
}))
const cycle: Cycle = {
  id: "cycle",
  version: 1,
  label: "November payroll",
  period_start: "2026-11-01",
  period_end: "2026-11-30",
  cutoff: "2026-11-20T00:00:00Z",
  pay_date: "2026-11-25",
  source: "Approved calendar",
  active: true,
}
const risk = (patch: Partial<CasePayroll> = {}): CasePayroll => ({
  case_id: 12,
  case_version: 1,
  cycle: null,
  settings: {
    version: 1,
    warning_days: 3,
    special_deadline: null,
    special_label: null,
    special_source: null,
    timezone: "Australia/Sydney",
    day_basis: "calendar",
  },
  state: "not_configured",
  explanation: "Choose cycle",
  evaluated_on: "2026-11-14",
  reasons: [],
  ...patch,
})
const auth = (capabilities = ["operations"]) =>
  ({
    identity: { user: { id: "ops" }, capabilities },
  }) as ReturnType<typeof useOptionalAuth>
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(useOptionalAuth).mockReturnValue(auth())
  vi.mocked(getCasePayroll).mockResolvedValue(risk())
  vi.mocked(getPayrollCycles).mockResolvedValue([cycle])
  vi.mocked(getCase).mockResolvedValue({ ...caseRecord(), version: 2 })
  vi.mocked(getCaseHistory).mockResolvedValue([])
  vi.mocked(selectPayrollCycle).mockResolvedValue(
    risk({ case_version: 2, cycle }),
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
function Panel({
  locked = false,
  editRequest = 0,
  compact = false,
}: {
  locked?: boolean
  editRequest?: number
  compact?: boolean
}) {
  const [record, setRecord] = useState(caseRecord())
  return (
    <CasePayrollPanel
      record={record}
      locked={locked}
      onRecord={setRecord}
      editRequest={editRequest}
      compact={compact}
    />
  )
}
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const save = () =>
  fireEvent.submit(screen.getByRole("form", { name: "Select payroll cycle" }))
async function edit() {
  fireEvent.click(await screen.findByText("Select applicable payroll cycle"))
}
function fill() {
  change("Payroll cycle", cycle.id)
  change("Cycle selection reason", "  Confirmed payroll schedule  ")
}

test.each(["attention", "not_configured", "not_applicable", "outside_window"])(
  "renders %s reminder facts and historical inactive cycles",
  async (state) => {
    const value = risk({
      state,
      cycle: { ...cycle, active: false },
      settings: {
        ...risk().settings,
        escalation_contact: "Payroll duty desk",
        warning_days:
          state === "attention" ? 1 : state === "not_configured" ? null : 3,
      },
      reasons: ["cutoff_today", "due_today", "overdue"].map((reason, i) => ({
        code: String(i),
        label: `Deadline ${i}`,
        deadline: cycle.cutoff,
        source: cycle.source,
        state: reason,
        days_remaining: 0,
      })),
    })
    vi.mocked(getCasePayroll).mockResolvedValue(value)
    vi.mocked(getPayrollCycles).mockResolvedValue([{ ...cycle, active: false }])
    render(<Panel />)
    await screen.findByText("November payroll (inactive)")
    expect(Boolean(screen.queryByText(/Payroll duty desk/))).toBe(state === "attention")
    expect(screen.getByText("25 Nov 2026")).toBeTruthy()
    await edit()
    expect(screen.getByRole("option", { name: /inactive/ })).toHaveProperty(
      "disabled",
      true,
    )
  },
)
test("a compact external edit request waits for data and preserves an already-open draft", async () => {
  const pending = deferred<CasePayroll>()
  vi.mocked(getCasePayroll)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(risk())
  const view = render(<Panel editRequest={1} compact />)
  expect(screen.queryByRole("form")).toBeNull()
  await act(async () => pending.resolve(risk()))
  await screen.findByRole("form")
  fill()
  view.rerender(<Panel editRequest={2} compact />)
  expect(screen.getByLabelText("Cycle selection reason")).toHaveProperty(
    "value",
    "  Confirmed payroll schedule  ",
  )
  expect(
    screen.getByText(
      "Choose the cycle for this Case and record why it applies.",
    ),
  ).toBeTruthy()
  expect(screen.getByText("Cutoff")).toBeTruthy()
})
test("valid cycle changes use the frozen Case version and show confirmed saved state", async () => {
  render(<Panel />)
  await edit()
  fill()
  save()
  await screen.findByText("Payroll cycle selection saved.")
  expect(selectPayrollCycle).toHaveBeenCalledWith(12, {
    expected_case_version: 1,
    cycle_id: "cycle",
    reason: "Confirmed payroll schedule",
  })
  expect(screen.queryByRole("form")).toBeNull()
})
test("clearing a previously selected cycle sends an explicit null identity", async () => {
  vi.mocked(getCasePayroll).mockResolvedValue(risk({ cycle }))
  render(<Panel />)
  await edit()
  change("Payroll cycle", "")
  change("Cycle selection reason", "No longer applicable")
  save()
  await screen.findByText("Payroll cycle selection saved.")
  expect(selectPayrollCycle).toHaveBeenCalledWith(
    12,
    expect.objectContaining({ cycle_id: null }),
  )
})
test("validation retains the draft, clears corrected fields, and rejects inactive selections", async () => {
  vi.mocked(getCasePayroll).mockResolvedValue(
    risk({ cycle: { ...cycle, active: false } }),
  )
  vi.mocked(getPayrollCycles).mockResolvedValue([
    { ...cycle, active: false },
    { ...cycle, id: "active", label: "Active payroll" },
  ])
  render(<Panel />)
  await edit()
  save()
  expect(screen.getByText("Choose an active payroll cycle.")).toBeTruthy()
  expect(selectPayrollCycle).not.toHaveBeenCalled()
  change("Payroll cycle", "active")
  change("Cycle selection reason", "Approved")
  save()
  await screen.findByText("Payroll cycle selection saved.")
})
test.each([null, new Error("Payroll offline")])(
  "payroll loading errors can be explicitly retried: %s",
  async (cause) => {
    vi.mocked(getCasePayroll).mockRejectedValueOnce(cause)
    render(<Panel />)
    expect((await screen.findByRole("alert")).textContent).toContain(
      cause instanceof Error
        ? cause.message
        : "Payroll information unavailable.",
    )
    fireEvent.click(screen.getByText("Refresh payroll reminder"))
    await screen.findByText("Select applicable payroll cycle")
  },
)
test.each(["resolve", "reject"] as const)(
  "unmounted reminder ignores late read %s",
  async (outcome) => {
    const pending = deferred<CasePayroll>()
    vi.mocked(getCasePayroll).mockReturnValue(pending.promise)
    const view = render(<Panel />)
    const signal = vi.mocked(getCasePayroll).mock.calls[0][1]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (outcome === "resolve") pending.resolve(risk())
      else pending.reject("late")
      await pending.promise.catch(() => {})
    })
  },
)
test("minute refresh reads current reminders without submitting the draft", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
  render(<Panel />)
  await edit()
  fill()
  const before = vi.mocked(getCasePayroll).mock.calls.length
  act(() => vi.advanceTimersByTime(60_000))
  await waitFor(() => expect(getCasePayroll).toHaveBeenCalledTimes(before + 1))
  expect(screen.getByLabelText("Cycle selection reason")).toHaveProperty(
    "value",
    "  Confirmed payroll schedule  ",
  )
  expect(selectPayrollCycle).not.toHaveBeenCalled()
})
test.each(["locked", "permission", "pending", "stale"] as const)(
  "cannot save while %s",
  async (fault) => {
    const pending = deferred<CasePayroll>()
    vi.mocked(selectPayrollCycle).mockReturnValue(pending.promise)
    const props = { record: caseRecord(), onRecord: vi.fn(), locked: false }
    const view = render(<CasePayrollPanel {...props} />)
    await edit()
    fill()
    if (fault === "locked")
      view.rerender(<CasePayrollPanel {...props} locked />)
    if (fault === "permission") {
      vi.mocked(useOptionalAuth).mockReturnValue(auth([]))
      view.rerender(<CasePayrollPanel {...props} />)
    }
    if (fault === "stale")
      view.rerender(
        <CasePayrollPanel
          {...props}
          record={{ ...caseRecord(), version: 2 }}
        />,
      )
    save()
    save()
    expect(selectPayrollCycle).toHaveBeenCalledTimes(
      fault === "pending" ? 1 : 0,
    )
    await act(async () => pending.resolve(risk({ cycle, case_version: 2 })))
  },
)
test("preview mode without authentication still allows a normal cycle selection", async () => {
  vi.mocked(useOptionalAuth).mockReturnValue(null)
  render(<Panel />)
  await edit()
  fill()
  save()
  await screen.findByText("Payroll cycle selection saved.")
})
test.each([
  new ApiError(
    422,
    "VALIDATION_ERROR",
    "Cycle must be active",
    {},
    undefined,
    {},
  ),
  new ApiError(
    422,
    "VALIDATION_ERROR",
    "Invalid reason",
    { reason: "Explain selection" },
    undefined,
    {},
  ),
])(
  "a definite validation rejection permits corrected resubmission",
  async (cause) => {
    vi.mocked(selectPayrollCycle)
      .mockRejectedValueOnce(cause)
      .mockResolvedValue(risk({ cycle, case_version: 2 }))
    render(<Panel />)
    await edit()
    fill()
    save()
    await screen.findByText("Refresh payroll reminder")
    expect(screen.queryByText("Review latest payroll selection")).toBeNull()
    change("Payroll cycle", "")
    change("Cycle selection reason", "Corrected")
    save()
    await screen.findByText("Payroll cycle selection saved.")
  },
)
test.each([
  new ApiError(409, "CONFLICT", "Case changed", {}, undefined, {}),
  new ApiError(403, "FORBIDDEN", "Access changed", {}, undefined, {}),
  null,
])(
  "an unconfirmed write retains the draft for refreshed review",
  async (cause) => {
    vi.mocked(selectPayrollCycle).mockRejectedValue(cause)
    render(<Panel />)
    await edit()
    fill()
    save()
    await screen.findByText("Review latest payroll selection")
    save()
    expect(selectPayrollCycle).toHaveBeenCalledOnce()
    vi.mocked(getCasePayroll).mockResolvedValue(risk({ case_version: 2 }))
    fireEvent.click(screen.getByText("Review latest payroll selection"))
    await screen.findByText("Saved state and your draft")
    expect(screen.getByLabelText("Cycle selection reason")).toHaveProperty(
      "value",
      "  Confirmed payroll schedule  ",
    )
    if (cause instanceof ApiError && cause.status === 403) {
      expect(screen.queryByText("Keep draft and continue editing")).toBeNull()
    } else {
      fireEvent.click(screen.getByText("Keep draft and continue editing"))
      expect(screen.queryByText("Saved state and your draft")).toBeNull()
      vi.mocked(selectPayrollCycle).mockResolvedValue(
        risk({ cycle, case_version: 3 }),
      )
      save()
      await screen.findByText("Payroll cycle selection saved.")
      expect(selectPayrollCycle).toHaveBeenLastCalledWith(
        12,
        expect.objectContaining({ expected_case_version: 2 }),
      )
    }
  },
)
test.each(["saved", "history"] as const)(
  "recovery recognises the original operation through %s and never repeats it",
  async (evidence) => {
    vi.mocked(selectPayrollCycle).mockRejectedValue(new Error("Network lost"))
    render(<Panel />)
    await edit()
    fill()
    save()
    await screen.findByText("Review latest payroll selection")
    vi.mocked(getCasePayroll).mockResolvedValue(
      risk({ case_version: 2, cycle: evidence === "saved" ? cycle : null }),
    )
    if (evidence === "history")
      vi.mocked(getCaseHistory).mockResolvedValue([
        {
          event_type: "case.payroll_cycle_selected",
          case_version: 2,
          actor_user_id: "ops",
          changes: { payroll_cycle_id: { old: null, new: cycle.id } },
          reason: "Confirmed payroll schedule",
        } as unknown as HistoryEvent,
      ])
    fireEvent.click(screen.getByText("Review latest payroll selection"))
    await screen.findByText(
      "This change is already reflected in the saved state or history. No repeat submission is needed.",
    )
    fireEvent.click(screen.getByText("Close reviewed change"))
    expect(screen.queryByRole("form")).toBeNull()
    expect(selectPayrollCycle).toHaveBeenCalledOnce()
  },
)
test("a confirmed write followed by a failed refresh is treated as uncertain", async () => {
  vi.mocked(getCase).mockRejectedValue(null)
  render(<Panel />)
  await edit()
  fill()
  save()
  await screen.findByText("Review latest payroll selection")
  expect(screen.getByText(/The selection could not be confirmed/)).toBeTruthy()
  save()
  expect(selectPayrollCycle).toHaveBeenCalledOnce()
})
test.each(["risk_version", "history_version", "error", "unknown"] as const)(
  "refresh refuses inconsistent or unavailable %s without unlocking the draft",
  async (fault) => {
    vi.mocked(selectPayrollCycle).mockRejectedValue(new Error("Write unknown"))
    render(<Panel />)
    await edit()
    fill()
    save()
    await screen.findByText("Review latest payroll selection")
    vi.mocked(getCasePayroll).mockResolvedValue(
      risk({ case_version: fault === "risk_version" ? 3 : 2 }),
    )
    if (fault === "history_version")
      vi.mocked(getCaseHistory).mockResolvedValue([
        { case_version: 3 } as HistoryEvent,
      ])
    if (fault === "error" || fault === "unknown")
      vi.mocked(getCase).mockRejectedValue(
        fault === "error" ? new Error("Read failed") : null,
      )
    fireEvent.click(screen.getByText("Review latest payroll selection"))
    await screen.findByText(
      /The Case changed while loading|Read failed|Could not refresh the Case/,
    )
    expect(screen.queryByText("Saved state and your draft")).toBeNull()
    save()
    expect(selectPayrollCycle).toHaveBeenCalledOnce()
  },
)
test("cancel and reopen retain a pending ambiguous draft and allow discarding after review", async () => {
  vi.mocked(selectPayrollCycle).mockRejectedValue(new Error("Write unknown"))
  const view = render(<Panel />)
  await edit()
  fill()
  save()
  await screen.findByText("Review latest payroll selection")
  fireEvent.click(screen.getByText("Cancel"))
  await edit()
  expect(screen.getByLabelText("Cycle selection reason")).toHaveProperty(
    "value",
    "  Confirmed payroll schedule  ",
  )
  fireEvent.click(screen.getByText("Cancel"))
  view.rerender(<Panel editRequest={3} />)
  await screen.findByRole("form")
  expect(screen.getByLabelText("Cycle selection reason")).toHaveProperty(
    "value",
    "  Confirmed payroll schedule  ",
  )
  vi.mocked(getCasePayroll).mockResolvedValue(risk({ case_version: 2 }))
  fireEvent.click(screen.getByText("Review latest payroll selection"))
  await screen.findByText("Discard this draft")
  fireEvent.click(screen.getByText("Discard this draft"))
  await edit()
  expect(screen.getByLabelText("Cycle selection reason")).toHaveProperty(
    "value",
    "",
  )
})
test.each(["save-success", "save-error", "refresh-success", "refresh-error"])(
  "unmount ignores late %s",
  async (outcome) => {
    const pending = deferred<CaseRecord>()
    const view = render(<Panel />)
    await edit()
    fill()
    if (outcome.startsWith("refresh")) {
      vi.mocked(selectPayrollCycle).mockRejectedValue(new Error("unknown"))
      save()
      await screen.findByText("Review latest payroll selection")
      vi.mocked(getCase).mockReturnValue(pending.promise)
      vi.mocked(getCasePayroll).mockResolvedValue(risk({ case_version: 2 }))
      fireEvent.click(screen.getByText("Review latest payroll selection"))
      fireEvent.click(screen.getByText("Review latest payroll selection"))
    } else {
      vi.mocked(getCase).mockReturnValue(pending.promise)
      save()
      await waitFor(() => expect(getCase).toHaveBeenCalledOnce())
    }
    view.unmount()
    await act(async () => {
      if (outcome.endsWith("success"))
        pending.resolve({ ...caseRecord(), version: 2 })
      else pending.reject("late")
      await pending.promise.catch(() => {})
    })
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
