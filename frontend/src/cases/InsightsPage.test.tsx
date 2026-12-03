// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest"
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
import { filterButton, selectFilter } from "../test/filterSelect.ts"
import InsightsPage, { elapsedDuration } from "./InsightsPage.tsx"
import { getTeamInsights, type TeamInsights } from "../api/insights.ts"
import { getPayrollCycles } from "../api/payroll.ts"
import { ApiError, NetworkError } from "../api/http.ts"
const account = vi.hoisted(() => ({ capabilities: ["operations"] as string[] }))
vi.mock("../auth/AuthContext.tsx", () => ({
  useOptionalAuth: () => ({
    identity: { user: { id: "self" }, capabilities: account.capabilities },
  }),
}))
vi.mock("../api/insights.ts", () => ({ getTeamInsights: vi.fn() }))
vi.mock("../api/payroll.ts", () => ({ getPayrollCycles: vi.fn() }))
vi.mock("../reconciliation/useReconciliation.ts", () => ({
  useReviewScope: () => "team-one",
}))
const report: TeamInsights = {
  scope: "me",
  scope_user_id: "self",
  average_open_age_seconds: null,
  open_age_sample_count: 0,
  open_age_excluded_count: 0,
  completion: {
    average_seconds: null,
    median_seconds: null,
    p90_seconds: null,
    sample_count: 0,
    excluded_count: 0,
    missing_history_count: 0,
    start: "2026-09-23",
    end: "2026-10-22",
    attribution: "completed_by_you",
    definition: "Elapsed creation to recorded reconciliation.",
    exclusions: { reopened: 0, invalid_timestamps: 0 },
  },
  evaluated_on: "2026-10-22",
  timezone: "Australia/Sydney",
  cycle_id: null,
  total: 0,
  needs_attention: 0,
  overdue: 0,
  due_today: 0,
  risks: {
    blocked: 0,
    inactive_owner: 0,
    payroll_risk: 0,
    late_payment: 0,
    reapproval_required: 0,
    action_due: 0,
    payment_review: 0,
    payment_verification: 0,
    finance_follow_up: 0,
    missing_information: 0,
  },
  ages: {},
  stages: {},
  unknown_payroll: 0,
  unknown_payment: 0,
  owners: [],
  activity: {
    start: "2026-09-23",
    end: "2026-10-22",
    days: 30,
    totals: { created: 0, completed: 0, transferred: 0 },
    daily: Array.from({ length: 30 }, (_, index) => ({
      date: new Date(Date.UTC(2026, 8, 23 + index)).toISOString().slice(0, 10),
      created: 0,
      completed: 0,
      transferred: 0,
    })),
    contributors: [],
  },
}
afterEach(() => {
  vi.useRealTimers()
  cleanup()
})
beforeEach(() => {
  account.capabilities = ["operations"]
  vi.mocked(getPayrollCycles).mockReset().mockResolvedValue([])
  vi.mocked(getTeamInsights).mockReset().mockResolvedValue(report)
})
test("failed reports never masquerade as zero counts and can be retried", async () => {
  vi.mocked(getTeamInsights).mockRejectedValueOnce(
    new Error("Report unavailable"),
  )
  render(<InsightsPage />)
  await screen.findByRole("heading", { name: "Insights unavailable" })
  expect(screen.queryByLabelText("My workload totals")).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "Retry insights" }))
  await screen.findByRole("heading", {
    name: "No work in progress in this scope",
  })
  expect(screen.getByText("No activity in this period")).toBeTruthy()
})
test("reselecting an applied filter keeps the verified report visible without a new request", async () => {
  account.capabilities = ["operations", "case_supervisor"]
  vi.mocked(getTeamInsights).mockResolvedValue({
    ...report,
    scope: "team",
    scope_user_id: null,
  })
  render(<InsightsPage />)
  await screen.findByLabelText("Team workload totals")
  for (const [label, value] of [
    ["Activity period", "Last 30 days"],
    ["Payroll cycle", "All cycles"],
  ]) {
    await selectFilter(label, value)
    expect(screen.queryByLabelText("Team workload totals")).not.toBeNull()
    expect(screen.queryByText("Loading team insights…")).toBeNull()
  }
  await userEvent.click(
    within(screen.getByRole("group", { name: "Insights scope" })).getByRole(
      "button",
      { name: "Team" },
    ),
  )
  expect(getTeamInsights).toHaveBeenCalledTimes(1)
})

test("activity measure and an accessible day selector display the exact recorded count", async () => {
  vi.mocked(getTeamInsights).mockResolvedValue({
    ...report,
    activity: {
      ...report.activity,
      totals: { created: 0, completed: 2, transferred: 0 },
      daily: report.activity.daily.map((day) => ({
        ...day,
        completed: day.date === "2026-10-22" ? 2 : 0,
      })),
    },
  })
  render(<InsightsPage />)
  await userEvent.click(
    await screen.findByRole("button", { name: /Calendar & daily details/ }),
  )
  await selectFilter("Inspect a day", "22 Oct 2026")
  expect(screen.getByRole("status").textContent).toBe(
    "22 Oct 2026 · 2 tasks completed",
  )
  await userEvent.click(screen.getByRole("button", { name: /Cases created/ }))
  expect(screen.getByRole("status").textContent).toBe(
    "22 Oct 2026 · 0 cases created",
  )
  expect(screen.getByText("No activity in this period")).toBeTruthy()
})
test("changing period requests new data and never shows stale totals while loading", async () => {
  render(<InsightsPage />)
  await screen.findByRole("button", { name: /^Activity period:/ })
  let release!: (data: TeamInsights) => void
  vi.mocked(getTeamInsights).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  await selectFilter("Activity period", "Last 7 days")
  await waitFor(() =>
    expect(getTeamInsights).toHaveBeenLastCalledWith(
      "",
      7,
      expect.any(AbortSignal),
      "me",
    ),
  )
  expect(screen.queryByLabelText("My workload totals")).toBeNull()
  expect(screen.getByRole("status").textContent).toContain(
    "Loading your insights",
  )
  release(report)
  await screen.findByRole("button", { name: /^Activity period:/ })
})

test("Operations receives a personal report and every queue drill-down stays assigned to them", async () => {
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  expect(screen.queryByLabelText("Insights scope")).toBeNull()
  expect(getTeamInsights).toHaveBeenCalledWith(
    "",
    30,
    expect.any(AbortSignal),
    "me",
  )
  for (const anchor of screen.getAllByRole("link"))
    expect(anchor.getAttribute("href")).toContain("owner=self")
  expect(
    within(
      screen.getByRole("region", { name: "Case processing time" }),
    ).getAllByText("—"),
  ).toHaveLength(3)
  expect(
    screen.getByText("No qualifying completions in this period"),
  ).toBeTruthy()
})

test("Supervisor can switch team and personal scope without exposing the previous report while loading", async () => {
  account.capabilities = ["operations", "case_supervisor"]
  vi.mocked(getTeamInsights).mockResolvedValueOnce({
    ...report,
    scope: "team",
    scope_user_id: null,
  })
  render(<InsightsPage />)
  await screen.findByLabelText("Team workload totals")
  await userEvent.click(
    within(screen.getByRole("group", { name: "Insights scope" })).getByRole(
      "button",
      { name: "My work" },
    ),
  )
  await screen.findByLabelText("My workload totals")
  expect(getTeamInsights).toHaveBeenLastCalledWith(
    "",
    30,
    expect.any(AbortSignal),
    "me",
  )
})

test("completion statistics show sample size and real elapsed durations", async () => {
  vi.mocked(getTeamInsights).mockResolvedValue({
    ...report,
    completion: {
      ...report.completion,
      average_seconds: 90000,
      median_seconds: 7200,
      p90_seconds: 172800,
      sample_count: 8,
    },
  })
  render(<InsightsPage />)
  const panel = await screen.findByRole("region", {
    name: "Case processing time",
  })
  expect(within(panel).getByText("1d 1h")).toBeTruthy()
  expect(within(panel).getByText("2h")).toBeTruthy()
  expect(within(panel).getByText("2d")).toBeTruthy()
  expect(panel.textContent).toContain("8 cases completed by you")
  expect(elapsedDuration(null)).toBe("—")
  expect(elapsedDuration(-1)).toBe("—")
  expect(elapsedDuration(30)).toBe("<1m")
})

test("a report for a different identity is never displayed as personal statistics", async () => {
  vi.mocked(getTeamInsights).mockResolvedValue({
    ...report,
    scope_user_id: "someone-else",
    total: 99,
  })
  render(<InsightsPage />)
  await screen.findByRole("heading", { name: "Insights unavailable" })
  expect(screen.queryByText("99")).toBeNull()
})

test("metric definitions appear beside their metric on demand, with only real exclusions shown", async () => {
  vi.mocked(getTeamInsights).mockResolvedValue({
    ...report,
    completion: {
      ...report.completion,
      excluded_count: 2,
      missing_history_count: 1,
      exclusions: { reopened: 2, invalid_timestamps: 0 },
    },
  })
  const { container } = render(<InsightsPage />)
  await screen.findByRole("region", { name: "Case processing time" })
  expect(container.querySelector(".metric-definitions")).toBeNull()
  expect(screen.queryByText(/Includes waiting time/)).toBeNull()
  await userEvent.click(
    screen.getByRole("button", { name: "How processing time is measured" }),
  )
  const help = screen.getByRole("dialog", {
    name: "How processing time is measured",
  })
  expect(help.textContent).toContain("Includes waiting time")
  expect(help.textContent).toContain(
    "not hands-on effort or a staff performance score",
  )
  expect(help.textContent).toContain("Only reconciliations recorded by you")
  expect(help.textContent).toContain("2 excluded: 2 reopened.")
  expect(help.textContent).toContain("1 case lacks completion history.")
  expect(help.textContent).not.toContain("0 invalid timestamps")
  await userEvent.keyboard("{Escape}")
  await userEvent.click(screen.getByRole("button", { name: "About Reports" }))
  expect(
    screen.getByRole("dialog", { name: "About Reports" }).textContent,
  ).toContain("Cycle uses the current case assignment")
  expect(
    screen.getByRole("dialog", { name: "About Reports" }).textContent,
  ).toContain("events you recorded")
})

test("zero metric exclusions create no filler in the processing help", async () => {
  render(<InsightsPage />)
  await screen.findByRole("region", { name: "Case processing time" })
  await userEvent.click(
    screen.getByRole("button", { name: "How processing time is measured" }),
  )
  const help = screen.getByRole("dialog", {
    name: "How processing time is measured",
  })
  expect(help.querySelectorAll(".metric-exclusions")).toHaveLength(0)
})

test("a failed background refresh keeps the last verified report and the inspected day", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  await userEvent.click(
    screen.getByRole("button", { name: /Calendar & daily details/ }),
  )
  await selectFilter("Inspect a day", "15 Oct 2026")
  vi.mocked(getTeamInsights).mockRejectedValueOnce(new NetworkError())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  vi.useRealTimers()
  expect(screen.getByRole("alert").textContent).toContain(
    "Showing the last successful update",
  )
  expect(screen.getByLabelText("My workload totals")).toBeTruthy()
  expect(filterButton("Inspect a day").getAttribute("aria-label")).toBe(
    "Inspect a day: 15 Oct 2026",
  )
  expect(
    screen.queryByRole("heading", { name: "Insights unavailable" }),
  ).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "Retry refresh" }))
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(filterButton("Inspect a day").getAttribute("aria-label")).toBe(
    "Inspect a day: 15 Oct 2026",
  )
})

test.each([401, 403])(
  "a permission failure (%i) clears a previous report instead of retaining it",
  async (status) => {
    render(<InsightsPage />)
    await screen.findByLabelText("My workload totals")
    vi.mocked(getTeamInsights).mockRejectedValueOnce(
      new ApiError(status, "DENIED", "Access changed", {}, undefined, {}),
    )
    await userEvent.click(
      screen.getByRole("button", { name: "Refresh insights" }),
    )
    await screen.findByRole("heading", { name: "Insights unavailable" })
    expect(screen.queryByLabelText("My workload totals")).toBeNull()
  },
)

test("an invalid identity on refresh clears even a previously verified snapshot", async () => {
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  vi.mocked(getTeamInsights).mockResolvedValueOnce({
    ...report,
    scope_user_id: "someone-else",
  })
  await userEvent.click(
    screen.getByRole("button", { name: "Refresh insights" }),
  )
  await screen.findByRole("heading", { name: "Insights unavailable" })
  expect(screen.queryByLabelText("My workload totals")).toBeNull()
})

test("a failed request after changing filters cannot show the old snapshot", async () => {
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  vi.mocked(getTeamInsights).mockRejectedValueOnce(new NetworkError())
  await selectFilter("Activity period", "Last 7 days")
  await screen.findByRole("heading", { name: "Insights unavailable" })
  expect(screen.queryByLabelText("My workload totals")).toBeNull()
})

test("Insights sections announce selected tabs and support horizontal keyboard navigation", async () => {
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  const tabs = within(
    screen.getByRole("tablist", { name: "Insights sections" }),
  )
  const overview = tabs.getByRole("tab", { name: "Overview", selected: true })
  overview.focus()
  await userEvent.keyboard("{End}")
  const activity = tabs.getByRole("tab", {
    name: "Processing activity",
    selected: true,
  })
  expect(document.activeElement).toBe(activity)
  expect(screen.getByRole("tabpanel", { name: "Processing activity" }).id).toBe(
    activity.getAttribute("aria-controls"),
  )
  await userEvent.keyboard("{ArrowLeft}")
  expect(tabs.getByRole("tab", { name: "My queue", selected: true })).toBe(
    document.activeElement,
  )
})

test("custom dates apply explicitly and keep the existing report until applied", async () => {
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  await selectFilter("Activity period", "Custom dates")
  fireEvent.change(screen.getByLabelText("Start date"), {
    target: { value: "2026-04-01" },
  })
  fireEvent.change(screen.getByLabelText("End date"), {
    target: { value: "2026-05-30" },
  })
  expect(getTeamInsights).toHaveBeenCalledTimes(1)
  expect(screen.getByLabelText("My workload totals")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Apply dates" }))
  await waitFor(() =>
    expect(getTeamInsights).toHaveBeenLastCalledWith(
      "",
      30,
      expect.any(AbortSignal),
      "me",
      { start: "2026-04-01", end: "2026-05-30" },
    ),
  )
  await selectFilter("Activity period", "Last 7 days")
  await waitFor(() =>
    expect(getTeamInsights).toHaveBeenLastCalledWith(
      "",
      7,
      expect.any(AbortSignal),
      "me",
    ),
  )
  expect(screen.queryByRole("form", { name: "Report date range" })).toBeNull()
})

test("invalid custom dates stay editable without fetching an invalid report", async () => {
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  await selectFilter("Activity period", "Custom dates")
  const start = screen.getByLabelText("Start date"),
    end = screen.getByLabelText("End date")
  for (const [from, to, message] of [
    ["", "2026-05-30", "Choose a valid start and end date."],
    ["2026-05-30", "2026-04-01", "End date must be on or after start date."],
    ["2026-01-01", "9999-12-31", "End date cannot be after today in Sydney."],
    ["2024-01-01", "2026-05-30", "Choose a range of up to 366 calendar days."],
  ]) {
    fireEvent.change(start, { target: { value: from } })
    fireEvent.change(end, { target: { value: to } })
    await userEvent.click(screen.getByRole("button", { name: "Apply dates" }))
    expect(screen.getByRole("alert").textContent).toContain(message)
    expect(getTeamInsights).toHaveBeenCalledTimes(1)
  }
  fireEvent.change(start, { target: { value: "2026-04-05" } })
  fireEvent.change(end, { target: { value: "2026-04-05" } })
  await userEvent.click(screen.getByRole("button", { name: "Apply dates" }))
  await waitFor(() =>
    expect(getTeamInsights).toHaveBeenLastCalledWith(
      "",
      30,
      expect.any(AbortSignal),
      "me",
      { start: "2026-04-05", end: "2026-04-05" },
    ),
  )
  expect(screen.queryByRole("alert")).toBeNull()
})

test("late custom-period responses cannot replace a newly selected preset", async () => {
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  await selectFilter("Activity period", "Custom dates")
  let release!: (value: TeamInsights) => void
  vi.mocked(getTeamInsights).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      }),
  )
  await userEvent.click(screen.getByRole("button", { name: "Apply dates" }))
  await waitFor(() => expect(getTeamInsights).toHaveBeenCalledTimes(2))
  const signal = vi.mocked(getTeamInsights).mock.calls[1][2]
  expect(screen.queryByLabelText("My workload totals")).toBeNull()
  await selectFilter("Activity period", "Last 7 days")
  await screen.findByLabelText("My workload totals")
  expect(signal.aborted).toBe(true)
  await act(async () => release({ ...report, total: 999 }))
  expect(screen.queryByText("999")).toBeNull()
})

test("every attention reason reads as words, including ones the page has no wording for", async () => {
  const { riskLabel } = await import("./InsightsPage.tsx")
  expect(riskLabel("late_payment")).toBe("Payment follow-up")
  expect(riskLabel("missing_information")).toBe("Missing information")
  expect(riskLabel("new_reason")).toBe("New reason")
})

test("cycle filter failure preserves verified totals and retries available and inactive cycles", async () => {
  vi.mocked(getPayrollCycles)
    .mockRejectedValueOnce(new Error("Down"))
    .mockResolvedValue([
      { id: "cycle-a", label: "Active cycle", active: true },
      { id: "cycle-b", label: "Past cycle", active: false },
    ] as Awaited<ReturnType<typeof getPayrollCycles>>)
  render(<InsightsPage />)
  await screen.findByText(
    "Cycle filters are unavailable. Current totals remain available.",
  )
  expect(await screen.findByLabelText("My workload totals")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Retry cycles" }))
  await waitFor(() => expect(getPayrollCycles).toHaveBeenCalledTimes(2))
  await selectFilter("Payroll cycle", "Past cycle")
  await waitFor(() =>
    expect(getTeamInsights).toHaveBeenLastCalledWith(
      "cycle-b",
      30,
      expect.any(AbortSignal),
      "me",
    ),
  )
})
test.each([false, true])(
  "late cycle and report failures after unmount are ignored (%s)",
  async (rejects) => {
    let rejectCycles: (e: unknown) => void
    let rejectReport: (e: unknown) => void
    vi.mocked(getPayrollCycles).mockReturnValue(
      new Promise((_r, reject) => {
        rejectCycles = reject
      }),
    )
    vi.mocked(getTeamInsights).mockReturnValue(
      new Promise((_r, reject) => {
        rejectReport = reject
      }),
    )
    const { unmount } = render(<InsightsPage />)
    unmount()
    await act(async () => {
      rejectCycles(rejects ? new Error("late") : null)
      rejectReport(null)
    })
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
test("revoked supervisor capability removes team totals before loading the personal scope", async () => {
  account.capabilities = ["operations", "case_supervisor"]
  vi.mocked(getTeamInsights).mockResolvedValueOnce({
    ...report,
    scope: "team",
    scope_user_id: null,
  })
  const view = render(<InsightsPage />)
  await screen.findByLabelText("Team workload totals")
  account.capabilities = ["operations"]
  view.rerender(<InsightsPage />)
  expect(screen.queryByLabelText("Team workload totals")).toBeNull()
  await screen.findByLabelText("My workload totals")
  expect(getTeamInsights).toHaveBeenLastCalledWith(
    "",
    30,
    expect.any(AbortSignal),
    "me",
  )
})
test("owner allocation and queue breakdowns link their actual scope and retain unknown history", async () => {
  account.capabilities = ["operations", "case_supervisor"]
  vi.mocked(getTeamInsights).mockResolvedValue({
    ...report,
    scope: "team",
    scope_user_id: null,
    total: 5,
    needs_attention: 2,
    open_age_excluded_count: 1,
    average_open_age_seconds: 3600,
    open_age_sample_count: 4,
    risks: { ...report.risks, blocked: 2 },
    ages: { "0-7": 3, "8-30": 2 },
    stages: { Requested: 3, Paid: 2, Reconciled: 4 },
    owners: [
      {
        user_id: "owner-a",
        display_name: "Active owner",
        active: true,
        total: 3,
        needs_attention: 1,
        overdue: 1,
        due_today: 0,
        risks: { ...report.risks },
        stages: {},
        ages: {},
      },
      {
        user_id: "owner-b",
        display_name: "Former owner",
        active: false,
        total: 2,
        needs_attention: 1,
        overdue: 0,
        due_today: 1,
        risks: { ...report.risks },
        stages: {},
        ages: {},
      },
    ],
  })
  render(<InsightsPage />)
  await screen.findByLabelText("Team workload totals")
  fireEvent.click(screen.getByRole("tab", { name: "Work allocation" }))
  expect(screen.getByText("Inactive account · reassign work")).toBeTruthy()
  expect(
    screen
      .getByRole("link", { name: "Active owner: 3 in progress" })
      .getAttribute("href"),
  ).toContain("owner=owner-a")
  expect(
    screen
      .getByRole("link", { name: "Former owner: 1 needs attention" })
      .getAttribute("href"),
  ).toContain("show=attention")
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  fireEvent.click(
    screen.getByRole("button", { name: "How open age is measured" }),
  )
  expect(
    screen.getByText("1 cases excluded because their timestamps are invalid."),
  ).toBeTruthy()
  expect(
    screen.getByRole("link", { name: /0-7 days/ }).getAttribute("href"),
  ).toContain("age=0-7")
})
test("custom date chip reopens the applied range; cancelling and Escape keep it unchanged", async () => {
  render(<InsightsPage />)
  await screen.findByLabelText("My workload totals")
  await selectFilter("Activity period", "Custom dates")
  fireEvent.change(screen.getByLabelText("Start date"), {
    target: { value: "2026-04-01" },
  })
  fireEvent.change(screen.getByLabelText("End date"), {
    target: { value: "2026-04-02" },
  })
  fireEvent.click(screen.getByRole("button", { name: "Apply dates" }))
  await waitFor(() => expect(getTeamInsights).toHaveBeenCalledTimes(2))
  fireEvent.click(document.querySelector(".insights-range-chip")!)
  expect((screen.getByLabelText("Start date") as HTMLInputElement).value).toBe(
    "2026-04-01",
  )
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.click(document.querySelector(".insights-range-chip")!)
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  )
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(getTeamInsights).toHaveBeenCalledTimes(2)
})
