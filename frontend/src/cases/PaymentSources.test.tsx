// @vitest-environment jsdom
import userEvent from "@testing-library/user-event"
import {
  allocationTool,
  allocationToolDisabled,
} from "../test/allocationTools.ts"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import type {
  PaymentSource,
  PaymentSourceList,
  SourceCase,
} from "../api/paymentSources.ts"
import { sampleWorkspace } from "../reconciliation/workflowFixtures.ts"

const api = vi.hoisted(() => ({ load: vi.fn(), workflow: vi.fn() }))
vi.mock("../api/paymentSources.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/paymentSources.ts")>()),
  loadPaymentSources: api.load,
}))
vi.mock("../auth/AuthContext.tsx", () => ({
  useOptionalAuth: () => ({
    identity: { user: { id: "actor" }, operations_team_id: "team" },
  }),
}))
vi.mock("../reconciliation/workflowServices.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../reconciliation/workflowServices.ts")>()),
  createPaymentWorkflowServices: api.workflow,
}))
import PaymentSources from "./PaymentSources.tsx"
import PaymentSourceTable from "./PaymentSourceTable.tsx"

const item = (id: number, extra: Partial<SourceCase> = {}): SourceCase => ({
  case_id: id,
  payment_id: `P-${id}`,
  subject: `Case ${id}`,
  stage: "Paid",
  allocated_amount: "100.00",
  matching: "matched",
  amount: "agrees",
  handling: "none",
  reconciled: false,
  archived: false,
  owner_display_name: "Sam",
  owner_needs_assignment: false,
  original_due_date: null,
  ...extra,
})
const source: PaymentSource = {
  id: "s1",
  source_name: "Ledger",
  source_context: "October",
  amount_basis: "total_pay",
  coverage_status: "complete",
  currency: "AUD",
  payment_date: "2026-10-20",
  total_amount: "300.00",
  allocated_amount: "300.00",
  unallocated_amount: "0.00",
  usable: true,
  issues: [],
  cases: [
    item(1, { reconciled: true }),
    item(2, { amount: "differs", handling: "in_review" }),
    item(3, {
      archived: true,
      owner_needs_assignment: true,
      owner_display_name: null,
      original_due_date: "2026-10-01",
      handling: "needs_evidence",
    }),
  ],
}
const list = (
  items: PaymentSource[],
  total = items.length,
): PaymentSourceList => ({ items, total, limit: 20, offset: 0 })

beforeEach(() =>
  window.history.replaceState(null, "", "/?view=workspace&queue=sources"),
)
afterEach(cleanup)

test("A21 and A24: each Case keeps its own result and archived work awaits Restore", async () => {
  api.load.mockResolvedValue(list([source]))
  render(<PaymentSources revision={0} />)
  const entry = await screen.findByLabelText("Source Ledger October")
  await userEvent.click(
    within(entry).getByRole("button", {
      name: "View details for Ledger October",
    }),
  )
  expect(
    within(entry).getByText(/In progress · 1 of 3 Cases reconciled/),
  ).toBeTruthy()
  expect(
    within(entry).getByText("Fully allocated", { exact: false }),
  ).toBeTruthy()
  for (const label of ["Matched", "Amount differs", "In review"])
    expect(within(entry).getAllByText(label).length).toBeGreaterThan(0)
  expect(
    within(entry).getByText(/Archived: a Supervisor must Restore/),
  ).toBeTruthy()
  expect(within(entry).getByText("Needs assignment")).toBeTruthy()
  expect(
    within(entry).queryByText("Overdue against its original due date"),
  ).toBeNull()
  expect(within(entry).getByText(/No owner recorded/)).toBeTruthy()
  expect(
    within(entry).getByRole("link", { name: "Case 3" }).getAttribute("href"),
  ).toContain("return=")
  expect(
    within(entry).getByRole("link", { name: "Case 3" }).getAttribute("href"),
  ).toContain("payment_source=s1#case-payment-review")
})

test("a source with no linked Cases opens the real shared allocation entry point", async () => {
  api.load.mockResolvedValue(
    list([
      {
        ...source,
        cases: [],
        allocated_amount: "0.00",
        unallocated_amount: "300.00",
      },
    ]),
  )
  api.workflow.mockReturnValue({
    workspace: vi
      .fn()
      .mockResolvedValue({ ...sampleWorkspace(), payment_id: "s1" }),
    operation: vi.fn(),
  })
  render(<PaymentSources revision={0} />)
  fireEvent.click(
    await screen.findByRole("button", { name: "Allocate or review source" }),
  )
  await screen.findByRole("form", { name: "Private allocation draft" })
  expect(api.workflow).toHaveBeenCalledWith("s1")
  expect(window.location.search).toContain("payment_id=s1")
  expect(await allocationToolDisabled("Save draft")).toBe(false)
})

test("the default view needs action; All sources reloads from the first page and the choice is kept in the address", async () => {
  api.load.mockResolvedValue(list([]))
  render(<PaymentSources revision={0} />)
  expect(await screen.findByText(/Nothing needs action/)).toBeTruthy()
  expect(api.load.mock.calls[0].slice(0, 2)).toEqual(["actionable", 0])
  fireEvent.click(screen.getByRole("button", { name: "All sources" }))
  await waitFor(() =>
    expect(api.load.mock.calls.at(-1)?.slice(0, 2)).toEqual(["all", 0]),
  )
  expect(window.location.search).toContain("source_view=all")
  expect(
    screen.getByRole("link", { name: "Upload payment evidence" }),
  ).toBeTruthy()
})

test("paging and a failed load are recoverable", async () => {
  api.load
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValueOnce(list([source], 45))
  render(<PaymentSources revision={0} />)
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry payment sources" }),
  )
  await screen.findByLabelText("Source Ledger October")
  api.load.mockResolvedValue({ ...list([source], 45), offset: 20 })
  fireEvent.click(screen.getByRole("button", { name: "Next" }))
  await waitFor(() =>
    expect(api.load.mock.calls.at(-1)?.slice(0, 2)).toEqual(["actionable", 20]),
  )
  expect(window.location.search).toContain("offset=20")
})

test.each([1, 2])(
  "source issues expand their retained details and allocation opens the exact source (%s issues)",
  async (count) => {
    const onOpen = vi.fn()
    const value: PaymentSource = {
      ...source,
      usable: false,
      issues: Array.from(
        { length: count },
        (_, index) => `Source issue ${index + 1}`,
      ),
      amount_basis: "legacy_basis",
      coverage_status: "unknown",
      payment_date: null,
      currency: null,
      total_amount: null,
      unallocated_amount: "not numeric",
      cases: [],
    }
    render(
      <PaymentSourceTable
        sources={[value]}
        returnTo="/?view=workspace"
        onOpen={onOpen}
      />,
    )
    await userEvent.click(
      screen.getByRole("button", {
        name: `${count} source ${count === 1 ? "issue" : "issues"}`,
      }),
    )
    expect(screen.getByText("legacy basis")).toBeTruthy()
    expect(screen.getByLabelText("Source issues").textContent).toContain(
      "Source issue 1",
    )
    expect(screen.getAllByText("Source cannot be used yet")).toHaveLength(2)
    expect(
      screen.getByText(
        "No Case is linked yet. Use Allocate / review to link this payment.",
      ),
    ).toBeTruthy()
    await userEvent.click(
      screen.getByRole("button", { name: "Allocate or review source" }),
    )
    expect(onOpen).toHaveBeenCalledExactlyOnceWith("s1")
    await userEvent.click(
      screen.getByRole("button", { name: "Hide details for Ledger October" }),
    )
    expect(
      screen
        .getByRole("button", { name: "View details for Ledger October" })
        .getAttribute("aria-expanded"),
    ).toBe("false")
  },
)

test("fully reconciled sources retain the individual case assessment and dates", async () => {
  const assessment: NonNullable<SourceCase["assessment"]> = {
    state: "no_open_exception",
    reasons: [],
    freshness: "current",
    case_version: 1,
    comparison_version: 1,
    expected: null,
    actual: null,
    variance: null,
    amount_basis: null,
    policy_version: 1,
    evaluated_at: "2026-11-14T00:00:00Z",
    next_action: null,
  }
  const value: PaymentSource = {
    ...source,
    assessment,
    cases: [
      item(1, {
        stage: "Reconciled",
        reconciled: true,
        assessment,
        original_due_date: "2026-11-20",
      }),
    ],
  }
  render(
    <PaymentSourceTable
      sources={[value]}
      returnTo="/?view=workspace"
      onOpen={vi.fn()}
    />,
  )
  await userEvent.click(
    screen.getByRole("button", { name: "View details for Ledger October" }),
  )
  expect(screen.getByText("1 of 1 reconciled")).toBeTruthy()
  expect(
    screen.getByRole("link", { name: "Open Case #1" }).getAttribute("href"),
  ).toContain("payment_source=s1")
  expect(screen.getByText("20 Nov 2026")).toBeTruthy()
})
