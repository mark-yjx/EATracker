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
import SourceReviewPanel from "./SourceReviewPanel.tsx"
import { request } from "../api/http.ts"
import { createSyntheticWorkflow } from "./workflowFixtures.ts"
import { deferred } from "../test/fixtures.ts"

vi.mock("../api/http.ts", async (original) => ({
  ...(await original<typeof import("../api/http.ts")>()),
  request: vi.fn(),
}))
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
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  ),
}))
const response = () => ({
  source_token: "source-v1",
  allocation_version: 3,
  effective: {
    amount: "10.00",
    currency: "AUD",
    paid_at: null,
    business: { reference: "A", original: "kept" },
  },
  issues: ["different amount"],
  affected_cases: [
    {
      id: 1,
      subject: "Active case",
      stage: "Paid",
      after_stage: "Paid",
      archived: false,
    },
    {
      id: 2,
      subject: "Archived case",
      stage: "Completed",
      after_stage: "Paid",
      archived: true,
    },
  ],
  rows: [
    {
      id: "row-1",
      outcome: "conflict",
      values: {
        amount: "11.00",
        currency: "AUD",
        paid_at: "2026-11-14",
        business: { reference: "B", new_field: "new" },
      },
    },
    {
      id: "row-2",
      outcome: "unknown",
      values: { amount: null, currency: null, paid_at: null },
    },
  ],
  proposals: [] as {
    id: string
    version: number
    row_id: string
    status: string
    reason: string
    can_review: boolean
    current: boolean
  }[],
  history: [] as {
    version: number
    status: string
    reason: string
    actor_id: string
    created_at: string
  }[],
})
let data: ReturnType<typeof response>
const onChanged = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  data = response()
  vi.mocked(request).mockImplementation(async (_method, _path, options) =>
    _method === "GET"
      ? data
      : {
          id: (options?.body as { operation_id: string }).operation_id,
          state: "succeeded",
          message: "Source decision saved",
        },
  )
})
afterEach(cleanup)
const show = () =>
  render(
    <SourceReviewPanel
      paymentId="payment-1"
      services={createSyntheticWorkflow({
        actor: "supervisor",
        loseNextReply: false,
        changeSource: false,
      })}
      scope="operator:team"
      onChanged={onChanged}
    />,
  )
async function open() {
  const view = show()
  await screen.findByText("Review conflicting source evidence")
  fireEvent.click(screen.getByText("Review conflicting source evidence"))
  return view
}
function confirm() {
  fireEvent.change(screen.getByLabelText("Source decision reason"), {
    target: { value: "Checked retained delivery" },
  })
  fireEvent.click(screen.getByRole("checkbox"))
}

test("source changes display every field, unchanged values, unknowns and affected archived cases", async () => {
  await open()
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "row-1" } })
  expect(screen.getByText("Source issues: different amount")).toBeTruthy()
  expect(screen.getByText("✓ Unchanged: AUD")).toBeTruthy()
  expect(screen.getByText("Δ Changed: 11.00")).toBeTruthy()
  expect(screen.getByText("new field")).toBeTruthy()
  expect(screen.getByText("original")).toBeTruthy()
  expect(screen.getByText(/Supervisor must Restore/)).toBeTruthy()
  expect(screen.getByText(/Active case: Paid → Paid/)).toBeTruthy()
  expect(
    screen
      .getByRole("button", { name: "Submit fixed source correction" })
      .matches(":disabled"),
  ).toBe(true)
  confirm()
  expect(
    screen
      .getByRole("button", { name: "Submit fixed source correction" })
      .matches(":disabled"),
  ).toBe(false)
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "row-2" } })
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false)
})
test("submission fixes the selected row, source token and allocation version, then refreshes the evidence", async () => {
  await open()
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "row-1" } })
  confirm()
  fireEvent.click(
    screen.getByRole("button", { name: "Submit fixed source correction" }),
  )
  await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
  expect(request).toHaveBeenCalledWith(
    "POST",
    "/api/actual-payments/payment-1/source-review/proposals",
    {
      body: {
        operation_id: expect.any(String),
        row_id: "row-1",
        source_token: "source-v1",
        allocation_version: 3,
        reason: "Checked retained delivery",
      },
    },
  )
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false)
  expect(screen.getByText("Source decision saved")).toBeTruthy()
})
test.each(["approve", "reject"])(
  "independent supervisor %s sends the fixed proposal version",
  async (decision) => {
    data.proposals = [
      {
        id: "proposal-1",
        version: 4,
        row_id: "row-1",
        status: "pending",
        reason: "Proposed reason",
        can_review: true,
        current: true,
      },
    ]
    data.history = [
      {
        version: 1,
        status: "rejected",
        reason: "Earlier reason",
        actor_id: "reviewer",
        created_at: "2026-11-14",
      },
    ]
    await open()
    confirm()
    fireEvent.click(
      screen.getByRole("button", {
        name: `${
          decision === "approve" ? "Approve" : "Reject"
        } source correction`,
      }),
    )
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
    expect(request).toHaveBeenCalledWith(
      "POST",
      "/api/actual-payments/payment-1/source-review/decisions",
      {
        body: {
          operation_id: expect.any(String),
          proposal_id: "proposal-1",
          expected_version: 4,
          decision,
          reason: "Checked retained delivery",
        },
      },
    )
    fireEvent.click(screen.getByText("Source decision history"))
    expect(screen.getByText("Earlier reason")).toBeTruthy()
  },
)
test("stale proposals allow rejection but cannot be approved; own proposals require an independent reviewer", async () => {
  data.proposals = [
    {
      id: "stale",
      version: 1,
      row_id: "missing",
      status: "pending",
      reason: "Stale",
      can_review: true,
      current: false,
    },
    {
      id: "own",
      version: 1,
      row_id: "row-2",
      status: "pending",
      reason: "Own",
      can_review: false,
      current: true,
    },
    {
      id: "done",
      version: 2,
      row_id: "missing",
      status: "approved",
      reason: "Complete",
      can_review: false,
      current: false,
    },
  ]
  await open()
  confirm()
  const stale = within(
    screen.getByRole("region", { name: "Source proposal stale" }),
  )
  expect(
    stale
      .getByRole("button", { name: "Approve source correction" })
      .matches(":disabled"),
  ).toBe(true)
  expect(
    stale
      .getByRole("button", { name: "Reject source correction" })
      .matches(":disabled"),
  ).toBe(false)
  expect(
    screen.getByText("An independent Supervisor must review this selection."),
  ).toBeTruthy()
  expect(
    within(screen.getByRole("region", { name: "Source proposal own" }))
      .getByRole("button", { name: "Reject source correction" })
      .matches(":disabled"),
  ).toBe(true)
  expect(
    within(
      screen.getByRole("region", { name: "Source proposal done" }),
    ).queryByRole("button"),
  ).toBeNull()
})
test("empty sources have no dependants and retained recovery blocks fresh submissions", async () => {
  data.affected_cases = []
  data.issues = []
  data.rows = []
  localStorage.setItem(
    "donut.operation.v1:operator:team:source-review:payment-1",
    "pending-id",
  )
  await open()
  expect(screen.getByText(/No current allocations/)).toBeTruthy()
  expect(screen.getByRole("combobox").matches(":disabled")).toBe(true)
  expect(
    screen.getByRole("button", { name: "Recover original operation" }),
  ).toBeTruthy()
})
test.each([new Error("Synthetic source outage"), "offline"])(
  "loading failure is readable even without a response",
  async (cause) => {
    vi.mocked(request).mockRejectedValueOnce(cause)
    show()
    expect((await screen.findByRole("alert")).textContent).toBe(
      cause instanceof Error
        ? cause.message
        : "Source review could not be loaded.",
    )
  },
)
test("refresh failure preserves retained evidence and unmount aborts late fetches", async () => {
  const view = await open()
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "row-1" } })
  confirm()
  vi.mocked(request).mockImplementation(async (method, _path, options) => {
    if (method === "GET") throw new Error("Refresh unavailable")
    return {
      id: (options?.body as { operation_id: string }).operation_id,
      state: "succeeded",
      message: "Saved",
    }
  })
  fireEvent.click(
    screen.getByRole("button", { name: "Submit fixed source correction" }),
  )
  expect(await screen.findByText("Refresh unavailable")).toBeTruthy()
  expect(screen.getByText("Δ Changed: 11.00")).toBeTruthy()
  view.unmount()
  const pending = deferred<ReturnType<typeof response>>()
  vi.mocked(request).mockReturnValueOnce(pending.promise)
  const next = show()
  const signal = vi.mocked(request).mock.calls.at(-1)![2]!.signal!
  next.unmount()
  expect(signal.aborted).toBe(true)
  await act(async () => pending.resolve(data))
})
test("aborted source rejection cannot revive an unmounted review", async () => {
  const pending = deferred<ReturnType<typeof response>>()
  vi.mocked(request).mockReturnValueOnce(pending.promise)
  const view = show()
  view.unmount()
  await act(async () => pending.reject(new Error("late")))
  expect(screen.queryByRole("alert")).toBeNull()
})
