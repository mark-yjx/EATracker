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
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import PayrollCalendar from "./PayrollCalendar.tsx"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import {
  getPayrollCycles,
  getPayrollSettings,
  getPayrollHistory,
  savePayrollSettings,
  savePayrollCycle,
  type Cycle,
  type PayrollSettings,
  type PayrollHistory,
} from "../api/payroll.ts"
import { ApiError, NetworkError } from "../api/http.ts"
import * as dateTime from "../dateTime.ts"
import { deferred } from "../test/fixtures.ts"

vi.mock("../api/payroll.ts", () => ({
  getPayrollCycles: vi.fn(),
  getPayrollSettings: vi.fn(),
  getPayrollHistory: vi.fn(),
  savePayrollSettings: vi.fn(),
  savePayrollCycle: vi.fn(),
}))
vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    disabled,
    error,
  }: {
    label: string
    value: string
    onChange: (s: string) => void
    disabled?: boolean
    error?: string
  }) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span>{error}</span>}
    </label>
  ),
}))
vi.mock("../ui/FilterSelect.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    options,
  }: {
    label: string
    value: string
    onChange: (s: string) => void
    options: { value: string; label: string }[]
  }) => (
    <label>
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  ),
}))
const settings: PayrollSettings = {
  version: 1,
  warning_days: 0,
  special_deadline: null,
  special_label: null,
  special_source: null,
  timezone: "Australia/Sydney",
  day_basis: "calendar_days",
}
const cycle: Cycle = {
  id: "cycle-1",
  version: 2,
  label: "November fortnight",
  period_start: "2026-11-01",
  period_end: "2026-11-14",
  cutoff: "2026-11-16T07:00:00Z",
  pay_date: "2026-11-18",
  source: "Approved calendar",
  active: true,
}
const entry = (id = "history-1"): PayrollHistory => ({
  id,
  actor_user_id: "ops",
  actor_name: "Operator",
  occurred_at: "2026-11-14T01:00:00Z",
  reason: "Approved change",
  before_values: { warning_days: 0 },
  after_values: { version: 2, warning_days: 3 },
})
const changed = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-11-14T00:00:00Z"))
  vi.spyOn(dateTime, "viewerTimeZone").mockReturnValue("Australia/Sydney")
  vi.mocked(useOptionalAuth).mockReturnValue({
    identity: {
      user: { id: "ops" },
      operations_team_id: "team",
      capabilities: ["operations", "case_supervisor"],
    },
  } as ReturnType<typeof useOptionalAuth>)
  vi.mocked(getPayrollSettings).mockResolvedValue(settings)
  vi.mocked(getPayrollCycles).mockResolvedValue([cycle])
  vi.mocked(getPayrollHistory).mockResolvedValue([])
  vi.mocked(savePayrollSettings).mockResolvedValue({ ...settings, version: 2 })
  vi.mocked(savePayrollCycle).mockResolvedValue({ ...cycle, version: 3 })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
const change = (label: string, value: string) =>
  fireEvent.change(
    screen.getByLabelText(label, { selector: "input,textarea,select" }),
    { target: { value } },
  )
async function show() {
  const view = render(<PayrollCalendar onChange={changed} />)
  await screen.findByRole("tab", { name: "Payroll cycles" })
  return view
}
async function reminders() {
  const view = await show()
  fireEvent.click(screen.getByRole("tab", { name: "Reminder rules" }))
  fireEvent.click(
    screen.getByRole("button", { name: "Edit reminder settings" }),
  )
  return view
}
async function editCycle() {
  const view = await show()
  fireEvent.click(
    screen.getByRole("button", { name: "Edit November fortnight" }),
  )
  return view
}
const save = () => fireEvent.submit(screen.getByRole("form"))

test("a supervisor can save and clear the contact used for payroll escalations", async () => {
  await reminders()
  change("Escalation contact (optional)", "  Payroll duty desk  ")
  change("Configuration change reason", "Ops trial")
  vi.mocked(getPayrollSettings).mockResolvedValue({ ...settings, version: 2, escalation_contact: "Payroll duty desk" })
  save()
  await screen.findByText(/Escalation contact · Payroll duty desk/)
  expect(savePayrollSettings).toHaveBeenCalledWith(expect.objectContaining({ expected_version: 1, escalation_contact: "Payroll duty desk" }))
  fireEvent.click(screen.getByRole("button", { name: "Edit reminder settings" }))
  expect(screen.getByLabelText("Escalation contact (optional)")).toHaveProperty("value", "Payroll duty desk")
  change("Escalation contact (optional)", "")
  change("Configuration change reason", "Remove trial contact")
  save()
  await waitFor(() => expect(savePayrollSettings).toHaveBeenLastCalledWith(expect.objectContaining({ expected_version: 2, escalation_contact: null })))
})

test.each([new Error("Calendar service unavailable"), null])(
  "load failure can be retried without enabling editors",
  async (cause) => {
    vi.mocked(getPayrollSettings).mockRejectedValueOnce(cause)
    render(<PayrollCalendar onChange={changed} />)
    expect(
      await screen.findByText(
        cause instanceof Error ? cause.message : "Payroll could not be loaded.",
      ),
    ).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Retry payroll" }))
    await screen.findByRole("tab", { name: "Payroll cycles" })
    fireEvent.click(screen.getByRole("button", { name: "Refresh payroll" }))
    await waitFor(() => expect(getPayrollSettings).toHaveBeenCalledTimes(3))
  },
)
test.each([true, false])(
  "unmounted initial load ignores late responses (reject %s)",
  async (rejects) => {
    const pending = deferred<PayrollSettings>()
    vi.mocked(getPayrollSettings).mockReturnValue(pending.promise)
    const view = render(<PayrollCalendar onChange={changed} />)
    const signal = vi.mocked(getPayrollSettings).mock.calls[0][0]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () =>
      rejects ? pending.reject("late") : pending.resolve(settings),
    )
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
test("cycle filters sort historical dates, search and clear, and open retained calendar sources", async () => {
  vi.mocked(getPayrollCycles).mockResolvedValue([
    cycle,
    {
      ...cycle,
      id: "c2",
      label: "Next fortnight",
      cutoff: "2026-11-30T07:00:00Z",
      pay_date: "2026-12-02",
    },
    {
      ...cycle,
      id: "past1",
      label: "October first",
      cutoff: "2026-10-08T07:00:00Z",
      pay_date: "2026-10-10",
    },
    {
      ...cycle,
      id: "past2",
      label: "October last",
      cutoff: "2026-10-22T07:00:00Z",
      pay_date: "2026-10-24",
    },
    { ...cycle, id: "inactive", label: "Withdrawn calendar", active: false },
  ])
  await show()
  fireEvent.click(
    screen.getByRole("button", { name: "Source: November fortnight" }),
  )
  expect(
    within(screen.getByRole("dialog")).getByText("Approved calendar"),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Done" }))
  change("Cycle status", "past")
  const rows = screen.getAllByRole("row")
  expect(rows[1].textContent).toContain("October last")
  expect(rows[2].textContent).toContain("October first")
  change("Search payroll cycles", "does not exist")
  expect(screen.getByText("No matching cycles")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  expect(
    screen.getByRole("button", { name: "History: October first" }),
  ).toBeTruthy()
  change("Cycle status", "inactive")
  expect(
    screen.getByRole("button", { name: "History: Withdrawn calendar" }),
  ).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", { name: "Source: Withdrawn calendar" }),
  )
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: /Close/ }),
  )
  expect(screen.queryByRole("dialog")).toBeNull()
})
test("history selection, pagination and retry retain the selected configuration", async () => {
  vi.mocked(getPayrollHistory)
    .mockResolvedValueOnce(
      Array.from({ length: 100 }, (_, index) => entry(String(index))),
    )
    .mockRejectedValueOnce(new Error("History outage"))
    .mockResolvedValue([])
  await show()
  fireEvent.click(
    screen.getByRole("button", { name: "History: November fortnight" }),
  )
  await screen.findByRole("button", { name: "Older updates" })
  expect(getPayrollHistory).toHaveBeenLastCalledWith(
    "cycle-1",
    0,
    expect.any(AbortSignal),
  )
  fireEvent.click(screen.getByRole("button", { name: "Older updates" }))
  await screen.findByText("History outage")
  fireEvent.click(screen.getByRole("button", { name: "Retry history" }))
  await screen.findByText("No updates recorded")
  expect(getPayrollHistory).toHaveBeenLastCalledWith(
    "cycle-1",
    100,
    expect.any(AbortSignal),
  )
  fireEvent.click(screen.getByRole("button", { name: "Newer updates" }))
  await waitFor(() =>
    expect(getPayrollHistory).toHaveBeenLastCalledWith(
      "cycle-1",
      0,
      expect.any(AbortSignal),
    ),
  )
  change("History for", "team")
  await waitFor(() =>
    expect(getPayrollHistory).toHaveBeenLastCalledWith(
      "team",
      0,
      expect.any(AbortSignal),
    ),
  )
})
test.each([true, false])(
  "leaving history cancels late results (reject %s)",
  async (rejects) => {
    const pending = deferred<PayrollHistory[]>()
    vi.mocked(getPayrollHistory).mockReturnValue(pending.promise)
    const view = await show()
    fireEvent.click(screen.getByRole("tab", { name: "Update history" }))
    expect(screen.getByText("Loading history…")).toBeTruthy()
    const signal = vi.mocked(getPayrollHistory).mock.calls[0][2]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () =>
      rejects ? pending.reject("late") : pending.resolve([entry()]),
    )
  },
)
test("history fallback message and empty settings history can be retried", async () => {
  vi.mocked(getPayrollHistory).mockRejectedValueOnce(null).mockResolvedValue([])
  await show()
  fireEvent.click(screen.getByRole("tab", { name: "Reminder rules" }))
  fireEvent.click(screen.getByRole("button", { name: "Settings history" }))
  await screen.findByText("History unavailable.")
  fireEvent.click(screen.getByRole("button", { name: "Retry history" }))
  await screen.findByText("No updates recorded")
})
test("special reminders require a complete deadline, source, label and change reason", async () => {
  await reminders()
  change("Calendar days before cutoff", "366")
  change("Deadline label", "Exam deadline")
  save()
  expect(
    screen.getByText("Enter 0–365 whole calendar days, or leave blank."),
  ).toBeTruthy()
  expect(screen.getByText("Enter the special deadline.")).toBeTruthy()
  expect(screen.getByText("Enter the source of this deadline.")).toBeTruthy()
  expect(savePayrollSettings).not.toHaveBeenCalled()
  change("Calendar days before cutoff", "")
  change("Deadline label", "")
  change("Deadline", "2026-11-20T10:00")
  change("Special deadline source", "Approved memo")
  change("Configuration change reason", "Update")
  save()
  expect(screen.getByText("Give this deadline a label.")).toBeTruthy()
  change("Deadline label", "Exam deadline")
  save()
  await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(savePayrollSettings).toHaveBeenCalledWith({
    expected_version: 1,
    escalation_contact: null,
    warning_days: null,
    special_deadline: "2026-11-19T23:00:00.000Z",
    special_label: "Exam deadline",
    special_source: "Approved memo",
    reason: "Update",
  })
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss saved confirmation" }),
  )
  expect(screen.queryByText(/Payroll configuration saved/)).toBeNull()
})
test("invalid local deadline is surfaced before a reminder write", async () => {
  await reminders()
  change("Deadline", "2026-11-20T10:00")
  change("Deadline label", "Special")
  change("Special deadline source", "Memo")
  change("Configuration change reason", "Update")
  vi.spyOn(dateTime, "deadlineInstant").mockImplementation(() => {
    throw new Error("Ambiguous local time")
  })
  save()
  expect(screen.getByText("Ambiguous local time")).toBeTruthy()
  expect(savePayrollSettings).not.toHaveBeenCalled()
})
test("new cycles validate every required field and chronological period before saving", async () => {
  await show()
  fireEvent.click(screen.getByRole("button", { name: "Add payroll cycle" }))
  save()
  expect(screen.getByText("Cycle label is required.")).toBeTruthy()
  expect(screen.getByText("Calendar source is required.")).toBeTruthy()
  for (const [label, value] of [
    ["Cycle label", "  New cycle  "],
    ["Period start", "2026-12-10"],
    ["Period end", "2026-12-01"],
    ["Payroll cutoff", "2026-12-15T10:00"],
    ["Pay date", "2026-12-17"],
    ["Calendar source", "  Approved calendar  "],
    ["Configuration change reason", "New schedule"],
  ])
    change(label, value)
  save()
  expect(
    screen.getByText("Period end must be on or after period start."),
  ).toBeTruthy()
  change("Period end", "2026-12-14")
  fireEvent.click(screen.getByRole("switch", { name: "Active cycle" }))
  save()
  await waitFor(() => expect(changed).toHaveBeenCalledOnce())
  expect(savePayrollCycle).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      expected_version: 0,
      label: "New cycle",
      source: "Approved calendar",
      active: false,
    }),
  )
})
test("clean editor closes directly while unsaved edits require a discard decision", async () => {
  await editCycle()
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.click(
    screen.getByRole("button", { name: "Edit November fortnight" }),
  )
  change("Cycle label", "Updated label")
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }))
  expect(screen.getByLabelText("Cycle label")).toHaveProperty(
    "value",
    "Updated label",
  )
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  fireEvent.click(screen.getByRole("button", { name: "Discard changes" }))
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(savePayrollCycle).not.toHaveBeenCalled()
})
test("cycle conflict reload preserves edits and saves only against the reviewed version", async () => {
  vi.mocked(savePayrollCycle).mockRejectedValueOnce(
    new ApiError(409, "CONFLICT", "Cycle changed", {}, undefined, {}),
  )
  await editCycle()
  change("Cycle label", "Reviewed schedule")
  change("Configuration change reason", "Approved change")
  save()
  await screen.findByRole("button", { name: "Reload configuration for review" })
  vi.mocked(getPayrollCycles).mockResolvedValue([{ ...cycle, version: 4 }])
  fireEvent.click(
    screen.getByRole("button", { name: "Reload configuration for review" }),
  )
  await screen.findByRole("region", { name: "Review saved state and draft" })
  fireEvent.click(
    screen.getByRole("button", { name: "Keep draft and continue editing" }),
  )
  save()
  await waitFor(() => expect(savePayrollCycle).toHaveBeenCalledTimes(2))
  expect(savePayrollCycle).toHaveBeenLastCalledWith(
    "cycle-1",
    expect.objectContaining({
      expected_version: 4,
      label: "Reviewed schedule",
    }),
  )
})
test.each([new Error("Review outage"), null])(
  "review reload failure keeps the uncertain draft frozen",
  async (cause) => {
    vi.mocked(savePayrollSettings).mockRejectedValue(new NetworkError())
    await reminders()
    change("Configuration change reason", "Approved change")
    save()
    await screen.findByRole("button", {
      name: "Reload configuration for review",
    })
    vi.mocked(getPayrollHistory).mockRejectedValueOnce(cause)
    fireEvent.click(
      screen.getByRole("button", { name: "Reload configuration for review" }),
    )
    await screen.findByText(
      cause instanceof Error
        ? cause.message
        : "Could not load saved configuration. Your draft is still kept.",
    )
    expect(
      screen
        .getByRole("button", { name: "Save reminders" })
        .matches(":disabled"),
    ).toBe(true)
  },
)
test("history newer than the configuration invalidates a review snapshot", async () => {
  vi.mocked(savePayrollSettings).mockRejectedValue(null)
  await reminders()
  change("Configuration change reason", "Approved change")
  save()
  await screen.findByText("Save outcome is not confirmed.")
  vi.mocked(getPayrollHistory).mockResolvedValue([entry()])
  fireEvent.click(
    screen.getByRole("button", { name: "Reload configuration for review" }),
  )
  await screen.findByText(
    "The configuration changed while loading. Reload it again; your draft is kept.",
  )
  expect(
    screen.queryByRole("button", { name: "Keep draft and continue editing" }),
  ).toBeNull()
})
test.each([true, false])(
  "late save completion does not refresh an unmounted calendar (reject %s)",
  async (rejects) => {
    const pending = deferred<Cycle>()
    vi.mocked(savePayrollCycle).mockReturnValue(pending.promise)
    const view = await editCycle()
    change("Configuration change reason", "Approved change")
    save()
    save()
    expect(savePayrollCycle).toHaveBeenCalledOnce()
    view.unmount()
    await act(async () =>
      rejects ? pending.reject("late") : pending.resolve(cycle),
    )
    expect(changed).not.toHaveBeenCalled()
  },
)
test("read-only and unassigned users can inspect calendar but cannot edit configuration", async () => {
  vi.mocked(useOptionalAuth).mockReturnValue(null)
  await show()
  expect(screen.queryByRole("button", { name: "Add payroll cycle" })).toBeNull()
  fireEvent.click(screen.getByRole("tab", { name: "Reminder rules" }))
  expect(screen.getByText("Supervisor access required to edit")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Settings history" })).toBeNull()
  fireEvent.click(screen.getByRole("tab", { name: "Update history" }))
  expect(getPayrollHistory).not.toHaveBeenCalled()
})

test("current-cycle overview opens the editor and retained calendar source", async () => {
  await show()
  fireEvent.click(
    screen.getByRole("button", {
      name: "Edit current cycle: November fortnight",
    }),
  )
  expect(
    screen.getByRole("dialog", { name: "Edit payroll cycle" }),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  fireEvent.click(screen.getByRole("button", { name: "Calendar source" }))
  expect(
    within(screen.getByRole("dialog")).getByText("Approved calendar"),
  ).toBeTruthy()
})
test("empty current-cycle overview links past records and starts a new cycle explicitly", async () => {
  vi.mocked(getPayrollCycles).mockResolvedValue([
    {
      ...cycle,
      id: "past",
      label: "Past cycle",
      pay_date: "2026-10-12",
      cutoff: "2026-10-10T00:00:00Z",
    },
  ])
  await show()
  fireEvent.click(screen.getByRole("button", { name: "View past cycles" }))
  expect(screen.getByLabelText("Cycle status")).toHaveProperty("value", "past")
  fireEvent.click(screen.getByRole("button", { name: "Add cycle" }))
  expect(screen.getByRole("dialog", { name: "Add payroll cycle" })).toBeTruthy()
})
test.each([null, "Special run"])(
  "special deadline source keeps its retained label %s",
  async (label) => {
    vi.mocked(getPayrollSettings).mockResolvedValue({
      ...settings,
      special_deadline: "2026-11-16T00:00:00Z",
      special_label: label,
      special_source: "Retained special run memo",
    })
    await show()
    fireEvent.click(screen.getByRole("tab", { name: "Reminder rules" }))
    fireEvent.click(
      screen.getByRole("button", { name: "View deadline source" }),
    )
    expect(
      within(screen.getByRole("dialog")).getByText("Retained special run memo"),
    ).toBeTruthy()
    expect(
      within(screen.getByRole("dialog")).getByRole("heading", {
        name: label ?? "Special deadline",
      }),
    ).toBeTruthy()
  },
)
test("calendar milestones update at the minute boundary without changing saved configuration", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
  vi.setSystemTime(new Date("2026-11-18T12:59:30Z"))
  await show()
  expect(
    screen.getByRole("region", { name: "Current payroll cycle" }).textContent,
  ).toContain("November fortnight")
  await act(async () => {
    vi.advanceTimersByTime(60_000)
  })
  expect(
    screen.getByRole("heading", { name: "No upcoming active cycle" }),
  ).toBeTruthy()
  expect(savePayrollCycle).not.toHaveBeenCalled()
})
test.each(["resolve", "reject"])(
  "late configuration review %s does not reopen an unmounted editor",
  async (mode) => {
    vi.mocked(savePayrollSettings).mockRejectedValue(new NetworkError())
    const view = await reminders()
    change("Configuration change reason", "Approved change")
    save()
    await screen.findByRole("button", {
      name: "Reload configuration for review",
    })
    const pending = deferred<PayrollHistory[]>()
    vi.mocked(getPayrollHistory).mockReturnValue(pending.promise)
    fireEvent.click(
      screen.getByRole("button", { name: "Reload configuration for review" }),
    )
    view.unmount()
    await act(async () => {
      if (mode === "resolve") pending.resolve([])
      else pending.reject(new Error("late"))
    })
    expect(changed).not.toHaveBeenCalled()
  },
)
test("matching retained audit entry confirms a save even when newer values are already current", async () => {
  vi.mocked(savePayrollSettings).mockRejectedValue(new NetworkError())
  await reminders()
  change("Calendar days before cutoff", "3")
  change("Configuration change reason", "Approved change")
  save()
  await screen.findByRole("button", { name: "Reload configuration for review" })
  vi.mocked(getPayrollSettings).mockResolvedValue({
    ...settings,
    version: 4,
    warning_days: 5,
  })
  vi.mocked(getPayrollHistory).mockResolvedValue([
    {
      ...entry(),
      after_values: {
        version: 2,
        warning_days: 3,
        special_deadline: null,
        special_label: null,
        special_source: null,
      },
    },
  ])
  fireEvent.click(
    screen.getByRole("button", { name: "Reload configuration for review" }),
  )
  await screen.findByRole("region", { name: "Review saved state and draft" })
  expect(
    screen.queryByRole("button", { name: "Keep draft and continue editing" }),
  ).toBeNull()
  expect(
    screen.getByRole("region", { name: "Review saved state and draft" })
      .textContent,
  ).toMatch(/recorded|saved|matches/i)
  expect(savePayrollSettings).toHaveBeenCalledOnce()
})
