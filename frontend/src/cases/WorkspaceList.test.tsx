// @vitest-environment jsdom
import type { ReactNode } from "react"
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
import WorkspaceList from "./WorkspaceList.tsx"
import { loadList, type ListRow } from "../api/workspaceList.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import { deferred } from "../test/fixtures.ts"
import { emptyView, saveView } from "./workspaceList.ts"

vi.mock("../api/workspaceList.ts", async (original) => ({
  ...(await original<typeof import("../api/workspaceList.ts")>()),
  loadList: vi.fn(),
}))
vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
vi.mock("./CaseReview.tsx", () => ({
  default: ({
    regionId,
    attention,
  }: {
    regionId: string
    attention: ReactNode
  }) => (
    <section id={regionId} aria-label="Retained case preview">
      {attention}
      <button>Preview detail</button>
    </section>
  ),
}))
type Result = Awaited<ReturnType<typeof loadList>>
const row: ListRow = {
  case_id: 12,
  payment_id: "P-12",
  subject: "Synthetic case",
  stage: "Paid",
  owner: null,
  owner_active: false,
  next_action: null,
  next_action_deadline: null,
  next_action_due_state: null,
  deadline: null,
  updated_at: "2026-11-14T01:00:00Z",
  pay_cycle: "November",
  reasons: [
    { code: "blocked", text: "Retained blocker" },
    { code: "action_due", text: "Follow up with payroll" },
    { code: "payment_review", text: "Check payment evidence" },
  ],
}
function result(): Result {
  return {
    page: {
      items: [row],
      total: 1,
      matching_cases: 1,
      needs_attention: 1,
      counts: {
        blocked: 1,
        inactive_owner: 1,
        payroll_risk: 0,
        late_payment: 0,
        action_due: 1,
        payment_review: 1,
        payment_verification: 0,
        finance_follow_up: 0,
        missing_information: 0,
      },
      unknown_payroll: 0,
      unknown_payment: 0,
      evaluated_on: "2026-11-14",
      limit: 20,
      offset: 0,
    },
    summary: null,
    owners: [
      { user_id: "ops", display_name: "Operator", active: true },
      {
        user_id: "11111111-1111-4111-8111-111111111111",
        display_name: null,
        active: false,
      },
    ],
  }
}
beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/?view=workspace")
  vi.mocked(useOptionalAuth).mockReturnValue({
    identity: { user: { id: "ops" }, capabilities: ["operations"] },
  } as ReturnType<typeof useOptionalAuth>)
  vi.mocked(loadList).mockResolvedValue(result())
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
async function show() {
  const view = render(<WorkspaceList revision={0} />)
  await screen.findByRole("list")
  return view
}
const filters = () =>
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }))
async function expectView(patch: object) {
  await waitFor(() =>
    expect(vi.mocked(loadList).mock.lastCall?.[0]).toMatchObject(patch),
  )
}

test("search shortcut respects modifiers and active text editing", async () => {
  await show()
  fireEvent.keyDown(document, { key: "/", ctrlKey: true })
  expect(document.activeElement).toBe(screen.getByRole("searchbox"))
  screen.getByRole("button", { name: "My cases" }).focus()
  fireEvent.keyDown(document, { key: "/" })
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "My cases" }),
  )
  fireEvent.keyDown(screen.getByRole("searchbox"), { key: "/", ctrlKey: true })
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "My cases" }),
  )
})
test("saved views apply only when no explicit view filters are in the address", async () => {
  window.history.replaceState(null, "", "/")
  saveView("ops", {
    ...emptyView,
    owner: "11111111-1111-4111-8111-111111111111",
    sort: "stage",
  })
  await show()
  await expectView({
    owner: "11111111-1111-4111-8111-111111111111",
    sort: "stage",
  })
  expect(screen.getByText("Owner: Former colleague")).toBeTruthy()
})
test("my cases toggles and stage/owner filters can be selected, toggled and cleared", async () => {
  await show()
  fireEvent.click(screen.getByRole("button", { name: "My cases" }))
  await expectView({ owner: "ops" })
  fireEvent.click(screen.getByRole("button", { name: "My cases" }))
  await expectView({ owner: "" })
  filters()
  const stage = within(screen.getByRole("group", { name: "Stage" }))
  fireEvent.click(stage.getByRole("button", { name: "Paid" }))
  await expectView({ stage: "Paid" })
  fireEvent.click(stage.getByRole("button", { name: "Paid" }))
  await expectView({ stage: "" })
  fireEvent.click(stage.getByRole("button", { name: "Approved" }))
  fireEvent.click(stage.getByRole("button", { name: "All stages" }))
  await expectView({ stage: "" })
  const owner = within(screen.getByRole("group", { name: "Owner" }))
  fireEvent.click(owner.getByRole("button", { name: /Operator/ }))
  await expectView({ owner: "ops" })
  fireEvent.click(owner.getByRole("button", { name: /Operator/ }))
  await expectView({ owner: "" })
  fireEvent.click(owner.getByRole("button", { name: /Former colleague/ }))
  await expectView({ owner: "11111111-1111-4111-8111-111111111111" })
  fireEvent.click(owner.getByRole("button", { name: "All owners" }))
  await expectView({ owner: "" })
  fireEvent.click(stage.getByRole("button", { name: "Paid" }))
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Filters" })).getByRole(
      "button",
      { name: "Clear" },
    ),
  )
  await expectView({ stage: "", owner: "", reason: "" })
  fireEvent.click(screen.getByRole("button", { name: "Show 1 case" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})
test("quick and detailed reason filters toggle the same server view", async () => {
  await show()
  const quick = within(
    screen.getByRole("group", { name: "Why Cases need attention" }),
  ).getByRole("button", { name: /Blocked/ })
  fireEvent.click(quick)
  await expectView({ reason: "blocked" })
  fireEvent.click(quick)
  await expectView({ reason: "" })
  filters()
  const button = within(
    screen.getByRole("group", { name: "Reason" }),
  ).getByRole("button", { name: /Blocked/ })
  fireEvent.click(button)
  await expectView({ reason: "blocked" })
  fireEvent.click(button)
  await expectView({ reason: "" })
  fireEvent.pointerDown(screen.getByRole("heading", { name: "Filters" }))
  expect(screen.getByRole("dialog")).toBeTruthy()
  fireEvent.keyDown(document, { key: "a" })
  expect(screen.getByRole("dialog")).toBeTruthy()
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole("dialog")).toBeNull()
  filters()
  fireEvent.click(document.querySelector(".wl-scrim")!)
  expect(screen.queryByRole("dialog")).toBeNull()
})
test.each(["due_today", "overdue"])(
  "shared %s filters can each be removed without clearing the others",
  async (due) => {
    window.history.replaceState(
      null,
      "",
      `/?view=workspace&stage=Paid&owner=11111111-1111-4111-8111-111111111111&reason=blocked&active=1&cycle=22222222-2222-4222-8222-222222222222&due=${due}&age=31%2B`,
    )
    await show()
    for (const name of [
      "stage",
      "owner",
      "reason",
      "in-progress",
      "payroll cycle",
      "action deadline",
      "case age",
    ])
      fireEvent.click(
        screen.getByRole("button", { name: `Remove ${name} filter` }),
      )
    await expectView({
      stage: "",
      owner: "",
      reason: "",
      activeOnly: undefined,
      cycle: undefined,
      actionStatus: undefined,
      age: undefined,
    })
    expect(screen.queryByLabelText("Applied filters")).toBeNull()
  },
)
test("clear all retains sort order while resetting search and all criteria", async () => {
  window.history.replaceState(
    null,
    "",
    "/?view=workspace&stage=Paid&sort=deadline&q=synthetic",
  )
  await show()
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }))
  await expectView({ ...emptyView, sort: "deadline" })
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "")
})
test("sort keyboard navigation wraps, Escape restores focus, and Tab/outside dismiss the menu", async () => {
  await show()
  const button = screen.getByRole("button", { name: /^Sort cases:/ })
  fireEvent.keyDown(button, { key: "ArrowDown" })
  expect(screen.queryByRole("menu")).toBeNull()
  fireEvent.click(button)
  const options = screen.getAllByRole("menuitemradio")
  expect(document.activeElement).toBe(options[0])
  fireEvent.keyDown(options[0], { key: "ArrowUp" })
  expect(document.activeElement).toBe(options.at(-1))
  fireEvent.keyDown(options.at(-1)!, { key: "ArrowDown" })
  expect(document.activeElement).toBe(options[0])
  fireEvent.keyDown(options[0], { key: "Escape" })
  expect(document.activeElement).toBe(button)
  expect(screen.queryByRole("menu")).toBeNull()
  fireEvent.click(button)
  fireEvent.keyDown(options[0], { key: "Tab" })
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Tab" })
  expect(screen.queryByRole("menu")).toBeNull()
  fireEvent.click(button)
  fireEvent.pointerDown(screen.getByRole("menu"))
  expect(screen.getByRole("menu")).toBeTruthy()
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole("menu")).toBeNull()
})
test("each finding from the same category and its follow-up contact survives in the dashboard and preview", async () => {
  const dashboard = result()
  dashboard.page.items = [{
    ...row,
    follow_up_contacts: [{ label: "Investigation contact", value: "Finance duty desk" }],
    reasons: [
      { code: "payment_review", text: "Actual is AUD 0.01 below expected." },
      { code: "payment_review", text: "The payroll PS Code conflicts with the request." },
      { code: "payment_review", text: "Chartfield is missing from the export." },
    ],
  }]
  vi.mocked(loadList).mockResolvedValue(dashboard)
  await show()
  expect(screen.getByText(/Finance duty desk/)).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: /^2 more reasons:/ }))
  const findings = screen.getByRole("list", { name: "Additional findings" })
  expect(findings.textContent).toContain("PS Code conflicts")
  expect(findings.textContent).toContain("Chartfield is missing")
  fireEvent.click(screen.getByRole("button", { name: "Review Synthetic case" }))
  const preview = screen.getByRole("region", { name: "Retained case preview" })
  for (const { text } of dashboard.page.items[0].reasons) expect(preview.textContent).toContain(text)
})
test("additional findings stay in reading order and support Escape and outside dismissal", async () => {
  await show()
  const button = screen.getByRole("button", { name: /^2 more reasons:/ })
  fireEvent.click(button)
  expect(screen.getByRole("list", { name: "Additional findings" }).textContent).toContain(
    "Follow up with payroll",
  )
  fireEvent(window, new Event("resize"))
  fireEvent(window, new Event("scroll"))
  fireEvent.pointerDown(screen.getByRole("list", { name: "Additional findings" }))
  expect(screen.getByRole("list", { name: "Additional findings" })).toBeTruthy()
  fireEvent.keyDown(document, { key: "x" })
  expect(screen.getByRole("list", { name: "Additional findings" })).toBeTruthy()
  fireEvent.keyDown(document, { key: "Escape" })
  expect(screen.queryByRole("list", { name: "Additional findings" })).toBeNull()
  expect(document.activeElement).toBe(button)
  fireEvent.click(button)
  fireEvent.pointerDown(button)
  expect(screen.getByRole("list", { name: "Additional findings" })).toBeTruthy()
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole("list", { name: "Additional findings" })).toBeNull()
})

test.each([
  ["Submitted to HR", "pending_verification", "Ask HR"],
  ["Payroll Processing", "pending_verification", "with Salaries"],
  ["Payroll Processing", "not_due", null],
] as const)("uses the stage and current evidence for suggested follow-up in %s (%s)", async (stage, state, expected) => {
  const dashboard = result()
  dashboard.page.items = [{ ...row, stage, reasons: [], payment_assessment: {
    state, reasons: [], freshness: "not_compared", expected: null, actual: null, variance: null, amount_basis: null,
    case_version: 1, comparison_version: null, policy_version: 0, evaluated_at: "", next_action: null,
  } }]
  vi.mocked(loadList).mockResolvedValue(dashboard)
  await show()
  const suggestion = screen.queryByText(/Suggested follow-up/)
  if (expected) expect(suggestion?.textContent).toContain(expected)
  else expect(suggestion).toBeNull()
})
test("a confirmed delay can be opened separately from records missing a due date", async () => {
  const dashboard = result()
  dashboard.page.counts.late_payment = 2
  dashboard.page.delayed_payments = 1
  vi.mocked(loadList).mockResolvedValue(dashboard)
  await show()
  const filter = screen.getByRole("button", { name: /Delayed payments.*1/ })
  fireEvent.click(filter)
  await expectView({ reason: "confirmed_delay", show: "attention" })
  expect(screen.getByText("Reason: Delayed payments")).toBeTruthy()
  fireEvent.click(filter)
  await expectView({ reason: "" })
})

test.each([
  ["Requested", "reapproval_required", "", "approver"],
  ["Requested", "payroll_risk", "", "payroll cut-off"],
  ["Approved", "", "", "Send the approved request to HR"],
  ["Paid", "payment_review", "ATTRIBUTION_CHARTFIELD", "project and payment reference"],
  ["Paid", "payment_review", "PS_CODE_REQUIRED", "PS code"],
  ["Paid", "payment_review", "AMOUNT_DIFFERENCE", "instalments"],
  ["Paid", "finance_follow_up", "FINANCE_FOLLOW_UP", "Finance investigation"],
  ["Payroll Processing", "payment_verification", "ASSESSMENT_PENDING", "Compare the updated evidence"],
])("explains the next step for %s and %s (%s)", async (stage, reason, code, expected) => {
  const dashboard = result()
  dashboard.page.items = [{ ...row, stage, reasons: reason ? [{ code: reason, text: "Recorded finding" }] : [],
    payment_assessment: { state: "pending_verification", reasons: [{ code, message: "Evidence check", kind: "action" }],
      freshness: "stale", expected: null, actual: null, variance: null, amount_basis: null, case_version: 1,
      comparison_version: null, policy_version: 0, evaluated_at: "", next_action: null } }]
  vi.mocked(loadList).mockResolvedValue(dashboard)
  await show()
  expect(screen.getByText(/Suggested follow-up/).textContent).toContain(expected)
})

test("clicking row content toggles preview while clicking a case link preserves its navigation", async () => {
  await show()
  fireEvent.click(screen.getByText("Unknown owner"))
  expect(
    screen.getByRole("region", { name: "Retained case preview" }),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Hide Synthetic case" }))
  expect(
    screen.queryByRole("region", { name: "Retained case preview" }),
  ).toBeNull()
  const link = screen.getByRole("link", { name: "Synthetic case" })
  link.addEventListener("click", (event) => event.preventDefault())
  fireEvent.click(link)
  expect(
    screen.queryByRole("region", { name: "Retained case preview" }),
  ).toBeNull()
  fireEvent.click(screen.getByText("Unknown owner"))
  fireEvent.keyDown(screen.getByRole("button", { name: "Preview detail" }), {
    key: "x",
  })
  expect(
    screen.getByRole("region", { name: "Retained case preview" }),
  ).toBeTruthy()
  fireEvent.keyDown(screen.getByRole("button", { name: "Preview detail" }), {
    key: "Escape",
  })
  expect(
    screen.queryByRole("region", { name: "Retained case preview" }),
  ).toBeNull()
})
test.each([new Error("Workspace outage"), "offline"])(
  "list errors support retry without trusting old page data",
  async (cause) => {
    vi.mocked(loadList).mockRejectedValueOnce(cause).mockResolvedValue(result())
    render(<WorkspaceList revision={0} />)
    await screen.findByText(
      cause instanceof Error
        ? cause.message
        : "Payment cases could not be loaded.",
    )
    fireEvent.click(screen.getByRole("button", { name: "Retry" }))
    await screen.findByRole("list")
  },
)
test.each([true, false])(
  "unmounted list ignores late response (reject %s)",
  async (rejects) => {
    const pending = deferred<Result>()
    vi.mocked(loadList).mockReturnValue(pending.promise)
    const view = render(<WorkspaceList revision={0} />)
    const signal = vi.mocked(loadList).mock.calls[0][1]
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () =>
      rejects ? pending.reject("late") : pending.resolve(result()),
    )
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
test("out-of-range pagination returns to page one and previous-page navigation uses the latest view", async () => {
  window.history.replaceState(null, "", "/?view=workspace&page=3")
  await show()
  await expectView({ page: 1 })
  const data = result()
  data.page.total = 45
  data.page.matching_cases = 45
  vi.mocked(loadList).mockResolvedValue(data)
  cleanup()
  window.history.replaceState(null, "", "/?view=workspace&page=2")
  await show()
  fireEvent.click(screen.getByRole("button", { name: "Previous page" }))
  await expectView({ page: 1 })
})
test("periodic refresh keeps an existing preview until its case leaves the result set", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
  await show()
  fireEvent.click(screen.getByRole("button", { name: "Review Synthetic case" }))
  await act(async () => {
    vi.advanceTimersByTime(60_000)
  })
  expect(
    screen.getByRole("region", { name: "Retained case preview" }),
  ).toBeTruthy()
  const data = result()
  data.page.items = []
  data.page.total = 0
  vi.mocked(loadList).mockResolvedValue(data)
  await act(async () => {
    vi.advanceTimersByTime(60_000)
  })
  expect(
    screen.queryByRole("region", { name: "Retained case preview" }),
  ).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "View all" }))
  await expectView({ show: "all" })
  await screen.findByText("No matching cases")
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }))
  await expectView({ show: "attention" })
})

test("All and Needs attention tabs update the server filter and clear a reason selection", async () => {
  window.history.replaceState(null, "", "/?view=workspace&reason=blocked")
  await show()
  fireEvent.click(
    within(screen.getByRole("group", { name: "Attention filter" })).getByRole(
      "button",
      { name: /^All/ },
    ),
  )
  await expectView({ show: "all", reason: "" })
  fireEvent.click(
    within(screen.getByRole("group", { name: "Attention filter" })).getByRole(
      "button",
      { name: /^Needs attention/ },
    ),
  )
  await expectView({ show: "attention", reason: "" })
})

function withWaits() {
  const dashboard = result()
  dashboard.page.bottlenecks = [
    { stage: "Requested", count: 0, longest_days: null, unrecorded: 0 },
    { stage: "Approved", count: 1, longest_days: 1, unrecorded: 0 },
    { stage: "Submitted to HR", count: 4, longest_days: 12, unrecorded: 1 },
    { stage: "Payroll Processing", count: 2, longest_days: null, unrecorded: 2 },
    { stage: "Paid", count: 3, longest_days: 0, unrecorded: 0 },
  ]
  return dashboard
}

test("waiting by stage lists open counts and longest waits, and opens the stage longest wait first", async () => {
  vi.mocked(loadList).mockResolvedValue(withWaits())
  render(<WorkspaceList revision={0} />)
  const group = await screen.findByRole("group", { name: "Where open cases are waiting" })
  const hr = within(group).getByRole("button", { name: "Submitted to HR: 4 open cases, longest 12 days, 1 without a recorded start" })
  expect(within(group).getByRole("button", { name: "Approved: 1 open case, longest 1 day" })).toBeTruthy()
  expect(within(group).getByRole("button", { name: "Payroll Processing: 2 open cases, start not recorded" })).toBeTruthy()
  expect(within(group).getByRole("button", { name: "Paid: 3 open cases, entered today" })).toBeTruthy()
  const empty = within(group).getByRole("button", { name: "Requested: 0 open cases" }) as HTMLButtonElement
  expect(empty.disabled).toBe(true)
  expect(within(empty).getByText("None open")).toBeTruthy()
  fireEvent.click(hr)
  await expectView({ stage: "Submitted to HR", sort: "stage_age" })
  fireEvent.click(hr)
  await expectView({ stage: "", sort: "stage_age" })
})

test("the summary is hidden when nothing is open and the threshold gap is shown separately", async () => {
  const dashboard = result()
  dashboard.page.bottlenecks = [{ stage: "Requested", count: 0, longest_days: null, unrecorded: 0 }]
  dashboard.page.past_expected_unconfigured = 3
  vi.mocked(loadList).mockResolvedValue(dashboard)
  await show()
  expect(screen.queryByRole("group", { name: "Where open cases are waiting" })).toBeNull()
  const gap = screen.getByText("Past expected payment date · delay threshold not set").parentElement!
  expect(within(gap).getByText("3")).toBeTruthy()
})

test("longest in stage is a sort choice", async () => {
  await show()
  fireEvent.click(screen.getByRole("button", { name: /^Sort cases/ }))
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Longest in stage" }))
  await expectView({ sort: "stage_age" })
})
