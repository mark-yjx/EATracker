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
import WorkspaceHistory from "./WorkspaceHistory.tsx"
import { request } from "../api/http.ts"
import type { ArchivedCaseList } from "../api/workspace.ts"
import { caseRecord, deferred } from "../test/fixtures.ts"
vi.mock("../api/http.ts", () => ({ request: vi.fn() }))
const page = (
  items: ArchivedCaseList["items"] = [],
  total = items.length,
): ArchivedCaseList => ({ items, total, offset: 0, limit: 20 })
beforeEach(() => {
  vi.resetAllMocks()
  window.history.replaceState(null, "", "/")
  vi.mocked(request).mockResolvedValue(page())
})
afterEach(cleanup)

test.each(["archived", "completed"] as const)(
  "%s empty state identifies the correct retained list",
  async (mode) => {
    render(<WorkspaceHistory mode={mode} revision={1} />)
    expect(screen.getByText("Loading retained cases…")).toBeTruthy()
    expect(await screen.findByText("No matching records")).toBeTruthy()
    expect(vi.mocked(request).mock.calls[0][1]).toBe(
      `/api/cases/${
        mode === "archived" ? "deprecated" : "completed"
      }?limit=20&offset=0`,
    )
    expect(screen.getByText("0 Cases")).toBeTruthy()
  },
)

test("completed filters preserve the applied results when reversed dates are rejected", async () => {
  window.history.replaceState(
    null,
    "",
    "/?q=reference&paid_from=2026-11-01&paid_to=2026-11-30&offset=20",
  )
  vi.mocked(request).mockResolvedValue(
    page(
      [{ ...caseRecord(), stage: "Paid", paid_at: "2026-11-13T01:00:00Z" }],
      22,
    ),
  )
  render(<WorkspaceHistory mode="completed" revision={1} />)
  await screen.findByText("22 Cases")
  expect(vi.mocked(request).mock.calls[0][1]).toContain(
    "q=reference&paid_from=2026-11-01&paid_to=2026-11-30",
  )
  fireEvent.change(screen.getByLabelText("Paid from"), {
    target: { value: "2026-12-01" },
  })
  fireEvent.submit(
    screen
      .getByRole("button", { name: "Apply history filters" })
      .closest("form")!,
  )
  expect(screen.getByRole("alert").textContent).toContain(
    "applied results have not changed",
  )
  expect(request).toHaveBeenCalledOnce()
  fireEvent.change(screen.getByLabelText("Paid to"), {
    target: { value: "2026-12-31" },
  })
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "  AEA-12  " },
  })
  await userEvent.click(
    screen.getByRole("button", { name: "Apply history filters" }),
  )
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
  expect(vi.mocked(request).mock.calls[1][1]).toContain(
    "offset=0&q=AEA-12&paid_from=2026-12-01&paid_to=2026-12-31",
  )
  expect(screen.queryByRole("alert")).toBeNull()
  const href = screen
    .getByRole("link", { name: "Open Case #12" })
    .getAttribute("href")!
  expect(decodeURIComponent(href)).toContain("history=completed")
  expect(decodeURIComponent(href)).toContain("paid_from=2026-12-01")
})

test("archive facts retain reason and actor, flag assignment and late payments, and tolerate missing legacy metadata", async () => {
  vi.mocked(request).mockResolvedValue(
    page([
      {
        ...caseRecord(),
        stage: "Reconciled",
        archived_at: "2026-11-13T00:00:00Z",
        archived_by_display_name: "Supervisor",
        archive_reason: "**Duplicate** source",
        owner_needs_assignment: true,
        owner_display_name: null,
        late_payment: {
          state: "paid_late",
          elapsed_days: 3,
          expected_payment_date: "2026-11-10",
          expected_payment_date_source: "Synthetic cycle",
          follow_up_after_days: 1,
          day_basis: "sydney_calendar_days",
          policy_version: 1,
        },
      },
      { ...caseRecord(13), stage: "Requested", owner_display_name: "Owner" },
    ]),
  )
  render(<WorkspaceHistory mode="archived" revision={1} />)
  await screen.findByText("2 Cases")
  for (const text of [
    "Supervisor",
    "Duplicate source",
    "Unknown owner",
    "Needs assignment",
    "Paid after the expected date",
    "Reason not recorded",
    "Date not recorded",
    "Not recorded",
  ])
    expect(screen.getByText(text)).toBeTruthy()
  expect(screen.queryByLabelText("Paid from")).toBeNull()
})

test("history pagination moves in pages of twenty and restores previous results", async () => {
  vi.mocked(request)
    .mockResolvedValueOnce(
      page(
        Array.from({ length: 20 }, (_, i) => caseRecord(i + 1)),
        21,
      ),
    )
    .mockResolvedValueOnce(page([caseRecord(21)], 21))
    .mockResolvedValueOnce(page([caseRecord()], 1))
  render(<WorkspaceHistory mode="completed" revision={1} />)
  await screen.findByText("Page 1")
  expect(
    screen.getByRole("button", { name: "Previous" }).matches(":disabled"),
  ).toBe(true)
  await userEvent.click(screen.getByRole("button", { name: "Next" }))
  await screen.findByText("Page 2")
  expect(
    screen.getByRole("button", { name: "Next" }).matches(":disabled"),
  ).toBe(true)
  await userEvent.click(screen.getByRole("button", { name: "Previous" }))
  await screen.findByText("1 Case")
  expect(vi.mocked(request).mock.calls[2][1]).toContain("offset=0")
})

test.each([new Error("History service unavailable"), "unknown"])(
  "failed history remains an error, then explicit retry reloads (%s)",
  async (cause) => {
    vi.mocked(request).mockRejectedValueOnce(cause)
    render(<WorkspaceHistory mode="archived" revision={1} />)
    await screen.findByRole("alert")
    expect(screen.queryByText("No matching records")).toBeNull()
    await userEvent.click(
      screen.getByRole("button", { name: "Retry history list" }),
    )
    await screen.findByText("No matching records")
  },
)

test.each(["-1", "1.5", "NaN"])(
  "invalid offset %s is reset before requesting history",
  async (offset) => {
    window.history.replaceState(null, "", `/?offset=${offset}`)
    render(<WorkspaceHistory mode="archived" revision={1} />)
    await screen.findByText("No matching records")
    expect(vi.mocked(request).mock.calls[0][1]).toContain("offset=0")
  },
)

test("revision change aborts and ignores a stale response", async () => {
  const pending = deferred<ArchivedCaseList>()
  vi.mocked(request).mockReturnValueOnce(pending.promise)
  const view = render(<WorkspaceHistory mode="archived" revision={1} />)
  const signal = vi.mocked(request).mock.calls[0][2]?.signal
  view.rerender(<WorkspaceHistory mode="archived" revision={2} />)
  await screen.findByText("No matching records")
  await act(async () => pending.resolve(page([caseRecord()])))
  expect(signal?.aborted).toBe(true)
  expect(screen.queryByText("Case 12")).toBeNull()
})
