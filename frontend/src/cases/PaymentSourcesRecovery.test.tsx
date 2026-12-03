// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { PaymentSourceList } from "../api/paymentSources.ts"
import { deferred } from "../test/fixtures.ts"
import PaymentSources from "./PaymentSources.tsx"
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  workflow: vi.fn(),
  identity: true,
}))
vi.mock("../api/paymentSources.ts", async (original) => ({
  ...(await original<typeof import("../api/paymentSources.ts")>()),
  loadPaymentSources: mocks.load,
}))
vi.mock("../auth/AuthContext.tsx", () => ({
  useOptionalAuth: () =>
    mocks.identity
      ? { identity: { user: { id: "actor" }, operations_team_id: "team" } }
      : null,
}))
vi.mock("../reconciliation/workflowServices.ts", () => ({
  createPaymentWorkflowServices: mocks.workflow,
}))
vi.mock("../reconciliation/AllocationPanel.tsx", () => ({
  default: ({
    onDirtyChange,
    onChanged,
    expectedPaymentId,
  }: {
    onDirtyChange: (dirty: boolean) => void
    onChanged: () => void
    expectedPaymentId: string
  }) => (
    <>
      <p>Editing {expectedPaymentId}</p>
      <button onClick={() => onDirtyChange(true)}>Change allocation</button>
      <button onClick={onChanged}>Allocation settled</button>
    </>
  ),
}))
vi.mock("./PaymentSourceTable.tsx", () => ({
  default: ({ onOpen }: { onOpen: (id: string) => void }) => (
    <button onClick={() => onOpen("payment-1")}>Open allocation</button>
  ),
}))
const page = (total = 1): PaymentSourceList => ({
  items: [{ id: "payment-1" } as PaymentSourceList["items"][number]],
  total,
  limit: 20,
  offset: 0,
  assessment_counts: {
    needs_action: 1,
    pending_verification: 2,
    no_open_exception: 3,
    not_due: 4,
  },
})
beforeEach(() => {
  vi.resetAllMocks()
  mocks.identity = true
  window.history.replaceState(null, "", "/?view=workspace&queue=sources")
  mocks.load.mockResolvedValue(page())
  mocks.workflow.mockReturnValue({})
})
afterEach(cleanup)

test.each(["-1", "1.5", "wrong", "9007199254740992"])(
  "invalid page offset %s safely starts at zero",
  async (offset) => {
    window.history.replaceState(null, "", `/?offset=${offset}`)
    render(<PaymentSources revision={0} />)
    await screen.findByRole("button", { name: "Open allocation" })
    expect(mocks.load).toHaveBeenCalledWith(
      "actionable",
      0,
      expect.any(AbortSignal),
    )
  },
)

test("pagination and view changes reset the server offset and preserve the URL", async () => {
  mocks.load.mockResolvedValue(page(45))
  render(<PaymentSources revision={0} />)
  await userEvent.click(await screen.findByRole("button", { name: "Next" }))
  await waitFor(() =>
    expect(mocks.load).toHaveBeenLastCalledWith(
      "actionable",
      20,
      expect.any(AbortSignal),
    ),
  )
  await userEvent.click(await screen.findByRole("button", { name: "Previous" }))
  await waitFor(() =>
    expect(mocks.load).toHaveBeenLastCalledWith(
      "actionable",
      0,
      expect.any(AbortSignal),
    ),
  )
  await userEvent.click(screen.getByRole("button", { name: "All sources" }))
  await waitFor(() =>
    expect(mocks.load).toHaveBeenLastCalledWith(
      "all",
      0,
      expect.any(AbortSignal),
    ),
  )
  await userEvent.click(screen.getByRole("button", { name: "Needs action" }))
  await waitFor(() =>
    expect(mocks.load).toHaveBeenLastCalledWith(
      "actionable",
      0,
      expect.any(AbortSignal),
    ),
  )
  expect(window.location.search).toContain("source_view=actionable")
})

test.each([false, true])(
  "dirty allocation close confirmation discard=%s retains or closes the workspace",
  async (discard) => {
    vi.spyOn(window, "confirm").mockReturnValue(discard)
    render(<PaymentSources revision={0} />)
    await userEvent.click(
      await screen.findByRole("button", { name: "Open allocation" }),
    )
    await userEvent.click(
      screen.getByRole("button", { name: "Change allocation" }),
    )
    fireEvent(
      screen.getByRole("dialog"),
      new Event("cancel", { bubbles: true, cancelable: true }),
    )
    expect(window.confirm).toHaveBeenCalledOnce()
    expect(!!screen.queryByRole("dialog")).toBe(!discard)
    expect(window.location.search.includes("payment_id=payment-1")).toBe(
      !discard,
    )
  },
)

test("a settled allocation rereads source totals and a clean close needs no confirmation", async () => {
  const confirm = vi.spyOn(window, "confirm")
  render(<PaymentSources revision={0} />)
  await userEvent.click(
    await screen.findByRole("button", { name: "Open allocation" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Allocation settled" }),
  )
  await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2))
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { bubbles: true, cancelable: true }),
  )
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(confirm).not.toHaveBeenCalled()
})

test.each(["identity", "workflow"])(
  "missing %s cannot open an editable payment workspace",
  async (reason) => {
    if (reason === "identity") mocks.identity = false
    else
      mocks.workflow.mockImplementation(() => {
        throw new Error("Invalid source")
      })
    window.history.replaceState(
      null,
      "",
      "/?payment_id=payment-1&source_view=all",
    )
    render(<PaymentSources revision={0} />)
    expect((await screen.findByRole("alert")).textContent).toContain(
      "This payment workspace is unavailable",
    )
    expect(
      screen.queryByRole("button", { name: "Change allocation" }),
    ).toBeNull()
  },
)

test("non-Error load failures use the fallback and retain a retry", async () => {
  mocks.load
    .mockRejectedValueOnce(null)
    .mockResolvedValueOnce({ ...page(0), items: [] })
  window.history.replaceState(null, "", "/?source_view=all")
  render(<PaymentSources revision={0} />)
  await screen.findByText("Payment sources could not be loaded.")
  await userEvent.click(
    screen.getByRole("button", { name: "Retry payment sources" }),
  )
  await screen.findByText(
    "No payment sources yet. Upload payment evidence to start.",
  )
})

test.each([false, true])(
  "stale source read after revision change is ignored (reject=%s)",
  async (reject) => {
    const stale = deferred<PaymentSourceList>()
    mocks.load
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ ...page(0), items: [] })
    const view = render(<PaymentSources revision={0} />)
    const signal = mocks.load.mock.calls[0][2] as AbortSignal
    view.rerender(<PaymentSources revision={1} />)
    await screen.findByText(
      "Nothing needs action. Choose All sources to see every record.",
    )
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (reject) stale.reject(new Error("Old failure"))
      else stale.resolve(page())
    })
    expect(screen.queryByText("Old failure")).toBeNull()
    expect(screen.queryByRole("button", { name: "Open allocation" })).toBeNull()
  },
)
