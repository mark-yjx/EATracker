// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import WorkspacePage from "./WorkspacePage.tsx"
import { loadList, type ListPage, type ListRow } from "../api/workspaceList.ts"
import { getCase } from "../api/caseDetails.ts"
import { getReconciliation } from "../api/reconciliation.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import { caseRecord, reconciliation, deferred } from "../test/fixtures.ts"
vi.mock("../api/workspaceList.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loadList: vi.fn(),
}))
vi.mock("../api/caseDetails.ts", () => ({ getCase: vi.fn() }))
vi.mock("../api/reconciliation.ts", () => ({ getReconciliation: vi.fn() }))
vi.mock("../api/payroll.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
}))
vi.mock("./PayrollCalendar.tsx", () => ({ default: () => null }))
vi.mock("../auth/AuthContext.tsx", () => ({
  useOptionalAuth: vi.fn(() => null),
}))

const row = (id: number, patch: Partial<ListRow> = {}): ListRow => ({
  case_id: id,
  payment_id: `AEA-${id}`,
  subject: `Case ${id}`,
  stage: "Approved",
  owner: "Demo Operations",
  owner_active: true,
  next_action: null,
  next_action_deadline: null,
  next_action_due_state: null,
  deadline: null,
  updated_at: "2026-10-21T10:44:00Z",
  pay_cycle: null,
  reasons: [],
  ...patch,
})
const page = (items: ListRow[], patch: Partial<ListPage> = {}): ListPage => ({
  items,
  total: items.length,
  matching_cases: items.length,
  needs_attention: items.filter((item) => item.reasons.length).length,
  counts: {
    blocked: 1,
    inactive_owner: 0,
    payroll_risk: 0,
    late_payment: 0,
    action_due: 1,
    payment_review: 0,
    payment_verification: 0,
    finance_follow_up: 0,
    missing_information: 0,
  },
  unknown_payroll: 1,
  unknown_payment: 0,
  evaluated_on: "2026-10-22",
  limit: 20,
  offset: 0,
  ...patch,
})

afterEach(() => {
  cleanup()
  window.history.replaceState(null, "", "/")
})
beforeEach(() => {
  sessionStorage.clear()
  window.history.replaceState(null, "", "/?view=workspace")
  vi.mocked(loadList).mockReset()
  vi.mocked(loadList).mockResolvedValue({
    page: page([
      row(12, {
        reasons: [
          { code: "action_due", text: "Action overdue: Ask finance" },
          { code: "blocked", text: "Open blocker: Letter missing" },
        ],
        next_action: "Ask finance",
        next_action_deadline: "2026-10-19",
        next_action_due_state: "overdue",
      }),
      row(13),
    ]),
    summary: { total: 2, blocked_count: 1, stage_counts: { Approved: 2 } },
    owners: [],
  })
  vi.mocked(getCase).mockImplementation(async (id) => caseRecord(id))
  vi.mocked(getReconciliation).mockImplementation(async (id) =>
    reconciliation(id),
  )
})

test("rows show reasons most serious first, the next action, deadline and stage step", async () => {
  render(<WorkspacePage onNew={vi.fn()} />)
  const list = await screen.findByRole("list")
  const first = within(list).getAllByRole("listitem")[0]
  // The most serious reason leads; a single additional reason is named.
  expect(
    within(first)
      .getAllByText(/Blocked|Action due/)
      .map((node) => node.textContent),
  ).toEqual(["Blocked", "Action due"])
  expect(within(first).getByLabelText("1 more reason: Action due")).toBeTruthy()
  expect(within(first).getByText("Overdue by 3 days")).toBeTruthy()
  expect(within(first).getByText("Ask finance", { exact: true })).toBeTruthy()
  expect(
    within(first)
      .getByRole("link", { name: "Update follow-up" })
      .getAttribute("href"),
  ).toBe("/cases/12#case-coordination")
  expect(within(list).getAllByRole("listitem")[1].textContent).toContain(
    "On track",
  )
  expect(
    screen.getByText("Payroll not configured").parentElement?.textContent,
  ).toContain("1")
  // Reasons with no Cases are not offered in the filters.
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: /^Filters/ }))
  expect(screen.queryByRole("button", { name: /Payment review/ })).toBeNull()
})

test("recorded stage age, follow-up and separate payroll cutoff are visible before expanding", async () => {
  vi.mocked(loadList).mockResolvedValue({
    page: page([
      row(12, {
        stage_recorded_at: "2026-10-18T00:00:00Z",
        days_in_stage: 4,
        next_action: "Ask **Payroll** for the missing reference.",
        next_action_deadline: "2026-10-26",
        next_action_due_state: "due",
        payroll_deadline: "2026-10-23T03:00:00Z",
        payroll_deadline_label: "November submission cutoff",
        payroll_deadline_source: "Published payroll calendar",
        deadline: "2026-10-23T03:00:00Z",
        deadline_label: "November submission cutoff",
        deadline_priority: "due_soon",
      }),
      row(13, {
        stage: "Reconciled",
        stage_recorded_at: "2026-10-21T00:00:00Z",
        days_in_stage: 1,
      }),
      row(14, {
        stage_recorded_at: null,
        days_in_stage: null,
        payroll_state: "not_configured",
      }),
      row(15, {
        payroll_state: "not_configured",
        payroll_deadline: "2026-10-23T03:00:00Z",
      }),
    ]),
    summary: null,
    owners: [],
  })
  render(<WorkspacePage onNew={vi.fn()} />)
  const rows = within(await screen.findByRole("list")).getAllByRole("listitem")
  expect(within(rows[0]).getByText("Stage recorded · 4 days ago")).toBeTruthy()
  expect(
    within(rows[0]).getByText("Ask Payroll for the missing reference."),
  ).toBeTruthy()
  expect(within(rows[0]).getByText("Due within 3 days")).toBeTruthy()
  expect(
    within(rows[0]).getByTitle("Source: Published payroll calendar"),
  ).toBeTruthy()
  expect(within(rows[0]).getByText(/^Follow-up due/)).toBeTruthy()
  expect(within(rows[1]).getByText("Complete. No further steps.")).toBeTruthy()
  expect(within(rows[1]).queryByRole("link", { name: /Record who/ })).toBeNull()
  expect(within(rows[1]).getByText(/^Completion recorded/)).toBeTruthy()
  expect(within(rows[2]).getByText("Stage start not recorded")).toBeTruthy()
  expect(within(rows[2]).getByText("No follow-up recorded.")).toBeTruthy()
  expect(
    within(rows[2]).getByText("Payroll timing not configured"),
  ).toBeTruthy()
  expect(
    within(rows[2])
      .getByRole("link", { name: /Record who to contact/ })
      .getAttribute("href"),
  ).toBe("/cases/14#case-coordination")
  expect(
    within(rows[3]).getByText("Payroll reminder threshold not configured"),
  ).toBeTruthy()
  expect(within(rows[3]).getByText("Payroll cutoff")).toBeTruthy()
})

test("one row expands into its reasons with links, and Escape returns focus", async () => {
  const user = userEvent.setup()
  render(<WorkspacePage onNew={vi.fn()} />)
  await user.click(
    await screen.findByRole("button", { name: "Review Case 12" }),
  )
  await screen.findByText("Description 12")
  expect(
    screen.getByRole("link", { name: /Go to Blockers/ }).getAttribute("href"),
  ).toBe("/cases/12#case-blockers")
  await user.click(screen.getByRole("button", { name: "Review Case 13" }))
  await screen.findByText("Description 13")
  expect(screen.queryByText("Description 12")).toBeNull()
  const button = screen.getByRole("button", { name: "Hide Case 13" })
  within(document.getElementById(button.getAttribute("aria-controls")!)!)
    .getByRole("link", { name: "Open case" })
    .focus()
  await user.keyboard("{Escape}")
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute("aria-expanded")).toBe("false")
})

test("filters and sort go to the server and into the page address", async () => {
  const user = userEvent.setup()
  render(<WorkspacePage onNew={vi.fn()} />)
  await screen.findByRole("list")
  await user.click(screen.getByRole("button", { name: /^Filters/ }))
  await user.click(
    within(screen.getByRole("dialog", { name: "Filters" })).getByRole(
      "button",
      { name: /Blocked/ },
    ),
  )
  await waitFor(() =>
    expect(vi.mocked(loadList).mock.lastCall?.[0]).toMatchObject({
      reason: "blocked",
      show: "attention",
      page: 1,
    }),
  )
  await user.click(screen.getByRole("button", { name: "Close filters" }))
  await user.click(screen.getByRole("button", { name: /^Sort cases:/ }))
  await user.click(
    screen.getByRole("menuitemradio", { name: "Nearest deadline" }),
  )
  await waitFor(() =>
    expect(vi.mocked(loadList).mock.lastCall?.[0]).toMatchObject({
      sort: "deadline",
    }),
  )
  expect(window.location.search).toBe(
    "?view=workspace&reason=blocked&sort=deadline",
  )
  await user.click(screen.getByRole("button", { name: "Remove reason filter" }))
  await waitFor(() =>
    expect(vi.mocked(loadList).mock.lastCall?.[0]).toMatchObject({
      reason: "",
    }),
  )
})

test("a view in the address wins over the remembered one", async () => {
  window.history.replaceState(
    null,
    "",
    "/?view=workspace&stage=Paid&sort=stage",
  )
  render(<WorkspacePage onNew={vi.fn()} />)
  await waitFor(() =>
    expect(vi.mocked(loadList).mock.calls[0]?.[0]).toMatchObject({
      stage: "Paid",
      sort: "stage",
      show: "attention",
    }),
  )
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: /^Filters/ }))
  expect(
    within(screen.getByRole("group", { name: "Stage" })).getByRole("button", {
      name: "Paid",
      pressed: true,
    }),
  ).toBeTruthy()
})

test("pagination waits for the debounced search and its results before requesting page two", async () => {
  const query = "Summary recovery"
  const pendingSearch = deferred<Awaited<ReturnType<typeof loadList>>>()
  const filteredRows = Array.from({ length: 21 }, (_, index) =>
    row(index + 100, { subject: `${query} ${index}`, stage: "Requested" }),
  )
  const filtered = (offset: number) => ({
    page: page(filteredRows.slice(offset, offset + 20), {
      total: 21,
      matching_cases: 21,
      stage_counts: { Requested: 21 },
      offset,
    }),
    summary: null,
    owners: [],
  })
  vi.mocked(loadList).mockImplementation(async (view) => {
    if (!view.q)
      return {
        page: page(
          Array.from({ length: 20 }, (_, index) => row(index + 1)),
          { total: 44, matching_cases: 44, stage_counts: { Requested: 21 } },
        ),
        summary: null,
        owners: [],
      }
    return view.page === 1
      ? pendingSearch.promise
      : filtered((view.page - 1) * 20)
  })
  const user = userEvent.setup()
  const mounted = render(<WorkspacePage onNew={vi.fn()} />)
  await screen.findByRole("list")
  const next = screen.getByRole("button", {
    name: "Next page",
  }) as HTMLButtonElement
  expect(next.disabled).toBe(false)
  await user.type(
    screen.getByRole("searchbox", { name: "Search cases" }),
    query,
  )
  // The old facet happens to match the new result, just as it did in the browser failure.
  await user.click(screen.getByRole("button", { name: /^Filters/ }))
  expect(screen.getByRole("button", { name: "Requested21" })).toBeTruthy()
  await user.keyboard("{Escape}")
  expect(next.disabled).toBe(true)
  await user.click(next)
  expect(vi.mocked(loadList).mock.calls.some(([view]) => view.page === 2)).toBe(
    false,
  )
  await waitFor(() =>
    expect(vi.mocked(loadList).mock.lastCall?.[0]).toMatchObject({
      q: query,
      page: 1,
    }),
  )
  expect(next.disabled).toBe(true)
  await act(async () => pendingSearch.resolve(filtered(0)))
  await waitFor(() => expect(next.disabled).toBe(false))
  await user.click(next)
  await waitFor(() =>
    expect(
      screen.getByRole("navigation", { name: "Case pages" }).textContent,
    ).toContain("21–21 of 21"),
  )
  expect(
    within(screen.getByRole("list")).getAllByRole("listitem"),
  ).toHaveLength(1)
  expect(vi.mocked(loadList).mock.lastCall?.[0]).toMatchObject({
    q: query,
    page: 2,
  })
  expect(new URLSearchParams(window.location.search).get("page")).toBe("2")
  mounted.unmount()
  render(<WorkspacePage onNew={vi.fn()} />)
  await waitFor(() =>
    expect(
      screen.getByRole("navigation", { name: "Case pages" }).textContent,
    ).toContain("21–21 of 21"),
  )
  expect(vi.mocked(loadList).mock.lastCall?.[0]).toMatchObject({
    q: query,
    page: 2,
  })
})

test("an account or team change rereads the list and closes expanded data", async () => {
  const identity = {
    user: { id: "a", username: "a", display_name: "A", active: true },
    operations_team_id: "one",
    capabilities: ["operations"],
  }
  vi.mocked(useOptionalAuth).mockReturnValue({
    identity,
  } as ReturnType<typeof useOptionalAuth>)
  const view = render(<WorkspacePage onNew={vi.fn()} />)
  await userEvent.click(
    await screen.findByRole("button", { name: "Review Case 12" }),
  )
  await screen.findByText("Description 12")
  vi.mocked(useOptionalAuth).mockReturnValue({
    identity: { ...identity, operations_team_id: "two" },
  } as ReturnType<typeof useOptionalAuth>)
  view.rerender(<WorkspacePage onNew={vi.fn()} />)
  await waitFor(() => expect(loadList).toHaveBeenCalledTimes(2))
  expect(screen.queryByText("Description 12")).toBeNull()
})

test("workspace refresh rereads its current filters without creating a case", async () => {
  const onNew = vi.fn()
  render(<WorkspacePage onNew={onNew} />)
  await waitFor(() => expect(loadList).toHaveBeenCalled())
  const before = vi.mocked(loadList).mock.calls.length
  await userEvent.click(
    screen.getByRole("button", { name: "Refresh workspace" }),
  )
  await waitFor(() => expect(loadList).toHaveBeenCalledTimes(before + 1))
  expect(onNew).not.toHaveBeenCalled()
})
