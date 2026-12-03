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
import BatchReconciliation from "./BatchReconciliation.tsx"
import {
  loadBatchOverview,
  reconcilePayments,
  completeCases,
  type BatchOverview,
  type BatchPayment,
  type BatchStatus,
} from "../api/paymentBatch.ts"
import { mockNativeDialog } from "../test/dialogEnvironment.ts"
import { deferred } from "../test/fixtures.ts"

vi.mock("../api/paymentBatch.ts", () => ({
  loadBatchOverview: vi.fn(),
  reconcilePayments: vi.fn(),
  completeCases: vi.fn(),
}))
const payment = (id: string, amount = "2000.00"): BatchPayment => ({
  payment_id: id,
  source_name: "Synthetic payroll",
  row: id,
  paid_on: "2026-10-05",
  amount,
  currency: "AUD",
  references: {},
  status: "ready",
  reasons: [],
  cases: [],
  match_case_id: 1,
})
const overview = (payments: BatchPayment[]): BatchOverview => ({
  evaluated_at: "2026-11-13T00:00:00Z",
  payments,
  summary: Object.fromEntries(
    [
      "unmatched",
      "needs_review",
      "source_issue",
      "difference",
      "ready",
      "unverified",
      "matched",
      "reconciled",
    ].map((status) => [
      status,
      {
        count: payments.filter((p) => p.status === status).length,
        amount: "0.00",
      },
    ]),
  ) as Record<BatchStatus, { count: number; amount: string }>,
  investigate_count: 0,
  cases_without_payment: [],
  cases_without_payment_expected: "0.00",
})

beforeEach(() => {
  vi.resetAllMocks()
  mockNativeDialog()
  window.history.replaceState(null, "", "/?view=reconciliation&show=ready")
})
afterEach(cleanup)

test("a filtered batch includes only matching search results and retains exact cents", async () => {
  vi.mocked(loadBatchOverview).mockResolvedValue(
    overview([
      payment("KEEP-1", "90071992547409.91"),
      payment("KEEP-2", "0.02"),
      payment("OTHER"),
    ]),
  )
  vi.mocked(reconcilePayments).mockResolvedValue({
    matching: { allocated: 2, skipped: 0, results: [] },
    completion: {
      reconciled: 1,
      skipped: 0,
      results: [{ case_id: 1, outcome: "reconciled", message: "" }],
    },
    already_reconciled: [],
  })
  render(<BatchReconciliation />)
  await screen.findByRole("button", { name: "Reconcile 3 payments" })
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "KEEP" } })
  await userEvent.click(
    screen.getByRole("button", { name: "Reconcile 2 payments" }),
  )
  const dialog = screen.getByRole("dialog", { name: "Reconcile payments" })
  expect(dialog.textContent).toContain("$90,071,992,547,409.93")
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Reconcile 2" }),
  )
  expect(reconcilePayments).toHaveBeenCalledWith(expect.any(String), [
    "KEEP-1",
    "KEEP-2",
  ])
  await screen.findByText("2 payments compared · 1 Case reconciled")
})

test("refresh keeps the last loaded rows and blocks batch writes until it succeeds", async () => {
  const initial = overview([payment("RETAIN-ME")])
  const next = deferred<BatchOverview>()
  vi.mocked(loadBatchOverview)
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(next.promise)
    .mockRejectedValueOnce(new Error("Service temporarily unavailable"))
  render(<BatchReconciliation />)
  const match = await screen.findByRole("button", {
    name: "Reconcile 1 payment",
  })
  await userEvent.click(
    screen.getByRole("button", { name: "Refresh reconciliation" }),
  )
  expect(screen.getByText("RETAIN-ME")).toBeTruthy()
  expect(match.matches(":disabled")).toBe(true)
  await act(async () => next.resolve(initial))
  await waitFor(() => expect(match.matches(":disabled")).toBe(false))
  await userEvent.click(
    screen.getByRole("button", { name: "Refresh reconciliation" }),
  )
  await screen.findByRole("alert")
  expect(screen.getByText("RETAIN-ME")).toBeTruthy()
  expect(match.matches(":disabled")).toBe(true)
  expect(reconcilePayments).not.toHaveBeenCalled()
})

test("a large batch is bounded and a lost response retries the same operation", async () => {
  vi.mocked(loadBatchOverview).mockResolvedValue(
    overview(Array.from({ length: 501 }, (_, i) => payment(`TX-${i}`))),
  )
  vi.mocked(reconcilePayments)
    .mockRejectedValueOnce(new Error("Response lost"))
    .mockResolvedValueOnce({
      matching: { allocated: 500, skipped: 0, results: [] },
      completion: { reconciled: 0, skipped: 0, results: [] },
      already_reconciled: [],
    })
  render(<BatchReconciliation />)
  await userEvent.click(
    await screen.findByRole("button", { name: "Reconcile 500 payments" }),
  )
  const dialog = screen.getByRole("dialog", { name: "Reconcile payments" })
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Reconcile 500" }),
  )
  await within(dialog).findByRole("alert")
  const first = vi.mocked(reconcilePayments).mock.calls[0]
  expect(first[1]).toHaveLength(500)
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Reconcile 500" }),
  )
  expect(vi.mocked(reconcilePayments).mock.calls[1]).toEqual(first)
  await screen.findByText("500 payments compared · 0 Cases reconciled")
})

test("an allocation failure is still shown when its Case completes from other evidence", async () => {
  vi.mocked(loadBatchOverview).mockResolvedValue(overview([payment("FAILED")]))
  vi.mocked(reconcilePayments).mockResolvedValue({
    matching: {
      allocated: 0,
      skipped: 1,
      results: [
        {
          payment_id: "FAILED",
          case_id: 1,
          outcome: "skipped",
          message: "The source changed; refresh and retry.",
        },
      ],
    },
    completion: {
      reconciled: 1,
      skipped: 0,
      results: [{ case_id: 1, outcome: "reconciled", message: "" }],
    },
    already_reconciled: [],
  })
  render(<BatchReconciliation />)
  await userEvent.click(
    await screen.findByRole("button", { name: "Reconcile 1 payment" }),
  )
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Reconcile 1",
    }),
  )
  await screen.findByText("0 payments compared · 1 Case reconciled")
  expect(
    screen.getByText(/The source changed; refresh and retry\./),
  ).toBeTruthy()
})

test("every batch exception remains available when more than eight results need attention", async () => {
  vi.mocked(loadBatchOverview).mockResolvedValue(
    overview(Array.from({ length: 9 }, (_, i) => payment(`FAILED-${i}`))),
  )
  vi.mocked(reconcilePayments).mockResolvedValue({
    matching: {
      allocated: 0,
      skipped: 9,
      results: Array.from({ length: 9 }, (_, i) => ({
        payment_id: `FAILED-${i}`,
        outcome: "skipped",
        message: `Source ${i} needs review.`,
      })),
    },
    completion: { reconciled: 0, skipped: 0, results: [] },
    already_reconciled: [],
  })
  render(<BatchReconciliation />)
  await userEvent.click(
    await screen.findByRole("button", { name: "Reconcile 9 payments" }),
  )
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Reconcile 9",
    }),
  )
  await userEvent.click(await screen.findByText("Show all 1 remaining results"))
  expect(
    screen.getByText(/Source 8 needs review\./).closest("details")?.open,
  ).toBe(true)
  for (let i = 0; i < 9; i++)
    expect(
      screen.getByText(new RegExp(`Source ${i} needs review\\.`)),
    ).toBeTruthy()
})

const linkedCase = (id = 12) => ({
  case_id: id,
  payment_id: `AEA-${id}`,
  subject: `Synthetic Case ${id}`,
  stage: "Paid",
  archived: false,
  expected: "10.00",
  allocated: "10.00",
  difference: "0.00",
})
test.each(["success", "partial", "none"])(
  "matched completion retains every result: %s",
  async (mode) => {
    window.history.replaceState(null, "", "/?view=reconciliation&show=matched")
    const row = {
      ...payment("matched"),
      status: "matched" as const,
      cases: [linkedCase()],
    }
    vi.mocked(loadBatchOverview).mockResolvedValue(
      overview([
        row,
        { ...row, payment_id: "duplicate" },
        {
          ...row,
          payment_id: "archived",
          cases: [{ ...linkedCase(13), archived: true }],
        },
        {
          ...row,
          payment_id: "early",
          cases: [{ ...linkedCase(14), stage: "Requested" }],
        },
      ]),
    )
    vi.mocked(completeCases).mockResolvedValue({
      reconciled: mode === "none" ? 0 : 1,
      skipped: mode === "success" ? 0 : 2,
      results: [
        ...(mode === "none"
          ? []
          : [
              {
                case_id: 12,
                outcome: "reconciled" as const,
                message: "Completed",
              },
            ]),
        ...(mode === "success"
          ? []
          : [
              {
                case_id: 12,
                outcome: "skipped" as const,
                message: "Changed source",
              },
              {
                case_id: 999,
                outcome: "paid" as const,
                message: "Review required",
              },
            ]),
      ],
    })
    render(<BatchReconciliation />)
    fireEvent.click(
      await screen.findByRole("button", { name: "Complete 1 Case" }),
    )
    const dialog = screen.getByRole("dialog", {
      name: "Complete reconciliation",
    })
    expect(dialog.textContent).toContain("1 Case")
    fireEvent.click(within(dialog).getByRole("button", { name: "Complete 1" }))
    await waitFor(() =>
      expect(completeCases).toHaveBeenCalledWith(expect.any(String), [12]),
    )
    await screen.findByText(
      mode === "success"
        ? "1 Case reconciled"
        : `${mode === "none" ? 0 : 1} ${
            mode === "none" ? "Cases" : "Case"
          } reconciled · 2 not completed`,
    )
    if (mode !== "success") {
      expect(screen.getByText(/Changed source/)).toBeTruthy()
      expect(screen.getByText("#999")).toBeTruthy()
    }
    expect(new URLSearchParams(location.search).get("show")).toBe(
      mode === "success" ? "reconciled" : "matched",
    )
    fireEvent.click(screen.getByRole("button", { name: "Dismiss result" }))
    expect(screen.queryByText(/not completed/)).toBeNull()
  },
)
test("completion cancellation does not write and a busy dialog cannot be dismissed", async () => {
  window.history.replaceState(null, "", "/?view=reconciliation&show=matched")
  vi.mocked(loadBatchOverview).mockResolvedValue(
    overview([
      {
        ...payment("matched"),
        status: "matched",
        cases: [linkedCase(), linkedCase(13)],
      },
    ]),
  )
  const pending = deferred<Awaited<ReturnType<typeof completeCases>>>()
  vi.mocked(completeCases).mockReturnValue(pending.promise)
  render(<BatchReconciliation />)
  fireEvent.click(
    await screen.findByRole("button", { name: "Complete 2 Cases" }),
  )
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(completeCases).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Complete 2 Cases" }))
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Complete 2",
    }),
  )
  expect(
    screen.getByRole("button", { name: "Working…" }).matches(":disabled"),
  ).toBe(true)
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  )
  expect(screen.getByRole("dialog")).toBeTruthy()
  await act(async () =>
    pending.resolve({ reconciled: 2, skipped: 0, results: [] }),
  )
  await screen.findByText("2 Cases reconciled")
})
test.each(["resolve", "reject"])(
  "late overview %s does not update an unmounted workspace",
  async (mode) => {
    const pending = deferred<BatchOverview>()
    vi.mocked(loadBatchOverview).mockReturnValue(pending.promise)
    const { unmount } = render(<BatchReconciliation />)
    expect(screen.getByText("Loading payments…")).toBeTruthy()
    const signal = vi.mocked(loadBatchOverview).mock.calls[0][0]!
    unmount()
    await act(async () => {
      if (mode === "resolve") pending.resolve(overview([]))
      else pending.reject(null)
    })
    expect(signal.aborted).toBe(true)
  },
)
test("unknown initial load failure can be retried without losing the chosen group", async () => {
  window.history.replaceState(null, "", "/?view=reconciliation&show=invalid")
  vi.mocked(loadBatchOverview)
    .mockRejectedValueOnce(null)
    .mockResolvedValue(overview([]))
  render(<BatchReconciliation />)
  await screen.findByText("Reconciliation could not be loaded.")
  fireEvent.click(screen.getByRole("button", { name: "Try again" }))
  await screen.findByText("Nothing to investigate.")
  fireEvent.click(screen.getByRole("button", { name: /Ready to match/ }))
  expect(screen.getByText("No payments here.")).toBeTruthy()
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "unknown" },
  })
  expect(screen.getByText("No payment matches this search.")).toBeTruthy()
})
test("unpaid table retains dates, late status, missing PS code, paging and search", async () => {
  window.history.replaceState(null, "", "/?view=reconciliation&show=unpaid")
  const data = overview([])
  data.cases_without_payment = Array.from({ length: 51 }, (_, i) => ({
    ...linkedCase(i + 1),
    expected: i === 0 ? null : "10.00",
    expected_payment_date: i === 0 ? null : "2026-11-01",
    late: i === 1,
    days_since_expected: i === 1 ? 13 : null,
    ps_code_missing: i === 0,
  }))
  vi.mocked(loadBatchOverview).mockResolvedValue(data)
  render(<BatchReconciliation />)
  await screen.findByText("PS code missing")
  expect(screen.getByText("Not recorded")).toBeTruthy()
  expect(screen.getByText("13 days late")).toBeTruthy()
  expect(screen.getAllByText("Waiting")).toHaveLength(48)
  expect(screen.queryByText("Synthetic Case 51")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Show 1 more" }))
  expect(screen.getByText("Synthetic Case 51")).toBeTruthy()
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "AEA-51" },
  })
  expect(screen.getByText("Synthetic Case 51")).toBeTruthy()
  expect(screen.queryByText("Synthetic Case 1")).toBeNull()
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "missing" },
  })
  expect(screen.getByText("No Case matches this search.")).toBeTruthy()
})
test("an empty unpaid queue makes no missing-payment claim about other groups", async () => {
  window.history.replaceState(null, "", "/?view=reconciliation&show=unpaid")
  vi.mocked(loadBatchOverview).mockResolvedValue(overview([]))
  render(<BatchReconciliation />)
  await screen.findByText("Every Case with Payroll has a payment.")
})
test("payment rows preserve negative, unknown and multi-case amounts with evidence search", async () => {
  window.history.replaceState(null, "", "/?view=reconciliation")
  const rows = [
    {
      ...payment("negative", "-3.00"),
      status: "difference" as const,
      cases: [{ ...linkedCase(), difference: "-3.00" }],
      references: {
        payment_reference: "REF-1",
        recipient_zid: "z123",
        ps_code: "PS",
        chartfield: "FUND",
      },
      reasons: ["Payroll review"],
    },
    {
      ...payment("unknown", null as unknown as string),
      paid_on: null,
      status: "source_issue" as const,
      cases: [
        { ...linkedCase(13), expected: null, difference: null, archived: true },
      ],
    },
    {
      ...payment("split", "invalid"),
      status: "needs_review" as const,
      cases: [linkedCase(14), linkedCase(15)],
    },
    ...Array.from({ length: 49 }, (_, i) => ({
      ...payment(`unmatched-${i}`),
      status: "unmatched" as const,
    })),
  ]
  const data = overview(rows)
  data.summary.difference.amount = "-3.00"
  data.summary.source_issue.amount = (null as unknown as string)
  data.summary.needs_review.amount = "invalid"
  vi.mocked(loadBatchOverview).mockResolvedValue(data)
  render(<BatchReconciliation />)
  await screen.findByText("negative")
  expect(screen.getByText("Payroll review")).toBeTruthy()
  expect(screen.getByText(/#13 · Paid · Archived/)).toBeTruthy()
  expect(screen.getAllByRole("link", { name: "Open case" }).length).toBe(1)
  fireEvent.click(screen.getByRole("button", { name: "Show 2 more" }))
  expect(screen.getByText("unmatched-48")).toBeTruthy()
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "z123" } })
  expect(screen.getByText("negative")).toBeTruthy()
  expect(screen.queryByText("unknown")).toBeNull()
})
test("retained outcomes are suppressed only when their Case was actually attempted", async () => {
  const rows = [{ ...payment("retained"), cases: [linkedCase()] }]
  vi.mocked(loadBatchOverview).mockResolvedValue(overview(rows))
  vi.mocked(reconcilePayments).mockResolvedValue({
    matching: {
      allocated: 1,
      skipped: 2,
      results: [
        {
          payment_id: "retained",
          case_id: 12,
          retained: true,
          outcome: "allocated",
          message: "Already retained",
        },
        {
          payment_id: "missing",
          case_id: 999,
          retained: true,
          outcome: "skipped",
          message: "Outside batch",
        },
      ],
    },
    completion: {
      reconciled: 0,
      skipped: 1,
      results: [
        {
          case_id: 12,
          outcome: "skipped",
          message: "Needs independent review",
        },
        { case_id: 999, outcome: "skipped", message: "No completion" },
      ],
    },
    already_reconciled: [13],
  })
  render(<BatchReconciliation />)
  fireEvent.click(
    await screen.findByRole("button", { name: "Reconcile 1 payment" }),
  )
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Reconcile 1",
    }),
  )
  await screen.findByText("1 payment compared · 1 Case reconciled")
  expect(screen.queryByText("Already retained")).toBeNull()
  expect(screen.getByText(/Needs independent review/)).toBeTruthy()
  expect(screen.getByText(/No completion/)).toBeTruthy()
})

test.each([false, true])('unpaid summary signals lateness only when an unpaid Case is late: %s', async late => {
  const data = overview([])
  data.cases_without_payment = [{ case_id: 12, payment_id: '', subject: 'Unpaid synthetic case', stage: 'Payroll Processing', archived: false, expected: '123.45', allocated: null, difference: null, expected_payment_date: '2026-11-12', late, days_since_expected: late ? 2 : 0, ps_code_missing: false }]
  data.cases_without_payment_expected = '123.45'
  vi.mocked(loadBatchOverview).mockResolvedValue(data)
  render(<BatchReconciliation />)
  const tile = await screen.findByRole('button', { name: /No payment yet/ })
  expect(tile.classList.contains('is-alert')).toBe(late)
  expect(tile.textContent).toContain('$123.45')
})

test("duplicate advisory identifies selected receipts before a batch write, including when its peer is filtered out", async () => {
  const warning = "2 distinct receipts each equal the full expected Above EA amount of AUD 2000.00 for AEA-2026-000001. Check the source records before matching to rule out a repeated payment."
  vi.mocked(loadBatchOverview).mockResolvedValue(overview([
    { ...payment("PAY-A"), duplicate_warning: warning },
    { ...payment("PAY-B"), duplicate_warning: warning },
    payment("OTHER"),
  ]))
  render(<BatchReconciliation />)
  const open = await screen.findByRole("button", { name: "Reconcile 3 payments" })
  expect(screen.getAllByText("Possible repeated payment.")).toHaveLength(2)
  await userEvent.click(open)
  const dialog = screen.getByRole("dialog")
  let note = within(dialog).getByRole("note", { name:"Possible repeated payments" })
  expect(note.textContent).toContain("2 selected payments need a duplicate check.")
  expect(within(note).getAllByText(warning)).toHaveLength(1)
  expect(vi.mocked(reconcilePayments)).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }))
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "PAY-A" } })
  await userEvent.click(screen.getByRole("button", { name: "Reconcile 1 payment" }))
  note = within(screen.getByRole("dialog")).getByRole("note")
  expect(note.textContent).toContain("1 selected payment needs a duplicate check.")
  expect(note.textContent).toContain("2 distinct receipts")
  expect(within(screen.getByRole("dialog")).getByRole("button",{name:"Reconcile 1"}).matches(":disabled")).toBe(false)
})
