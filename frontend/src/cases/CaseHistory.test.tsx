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
import CaseHistory from "./CaseHistory.tsx"
import { getCaseHistory, type HistoryEvent } from "../api/caseDetails.ts"
import { deferred } from "../test/fixtures.ts"

vi.mock("../api/caseDetails.ts", () => ({ getCaseHistory: vi.fn() }))
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Read failed"
const event = (
  id: string,
  values: Partial<HistoryEvent> = {},
): HistoryEvent => ({
  id,
  event_type: "case.updated",
  actor_user_id: "user",
  actor_display_name: "Synthetic reviewer",
  occurred_at: "2026-11-13T01:02:03Z",
  case_version: 3,
  changes: {},
  reason: null,
  details: {},
  ...values,
})
beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

test("loading and failed history are distinct from an empty successful history", async () => {
  let reject: (error: Error) => void
  vi.mocked(getCaseHistory)
    .mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail
      }),
    )
    .mockResolvedValueOnce([])
  render(<CaseHistory id={12} version={1} message={message} />)
  expect(screen.getByText("Loading history…")).toBeTruthy()
  await act(async () => reject(new Error("Synthetic outage")))
  expect(screen.getByRole("alert").textContent).toContain("Synthetic outage")
  expect(screen.queryByText("No history recorded.")).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "Retry history" }))
  expect(await screen.findByText("No history recorded.")).toBeTruthy()
  expect(getCaseHistory).toHaveBeenCalledTimes(2)
})

test("case changes abort stale reads and show only the new case history", async () => {
  const old = deferred<HistoryEvent[]>()
  vi.mocked(getCaseHistory)
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce([event("new", { reason: "Current case" })])
  const view = render(<CaseHistory id={12} version={1} message={message} />)
  const signal = vi.mocked(getCaseHistory).mock.calls[0][1]!
  view.rerender(<CaseHistory id={13} version={1} message={message} />)
  await screen.findByText("Current case")
  expect(signal.aborted).toBe(true)
  await act(async () => old.resolve([event("old", { reason: "Wrong case" })]))
  expect(screen.queryByText("Wrong case")).toBeNull()
})

test("an aborted failed read cannot replace an already loaded next case", async () => {
  let reject: (error: Error) => void
  vi.mocked(getCaseHistory)
    .mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail
      }),
    )
    .mockResolvedValueOnce([])
  const view = render(<CaseHistory id={12} version={1} message={message} />)
  view.rerender(<CaseHistory id={13} version={1} message={message} />)
  await screen.findByText("No history recorded.")
  await act(async () => reject(new Error("Stale failure")))
  expect(screen.queryByText("Stale failure")).toBeNull()
})

test("history preserves ordering, groups dates, toggles technical values and expands limits", async () => {
  vi.mocked(getCaseHistory).mockResolvedValue([
    event("latest", { changes: { stage: { old: "Paid", new: "Reconciled" } } }),
    event("earlier", {
      changes: {
        owner_user_id: { old: "old-id", new: "new-id" },
        payroll_cycle_id: { old: 1, new: 2 },
      },
      details: {
        previous_owner_display_name: "Old owner",
        new_owner_display_name: "New owner",
        previous_cycle_label: "Old cycle",
        new_cycle_label: "New cycle",
      },
    }),
    event("yesterday", {
      occurred_at: "2026-11-12T01:02:03Z",
      reason: "Earlier saved value",
      actor_display_name: null,
    }),
  ])
  render(<CaseHistory id={12} version={3} limit={2} message={message} />)
  await screen.findByText("New owner")
  expect(document.querySelectorAll(".history-event")).toHaveLength(2)
  expect(document.querySelectorAll(".history-day")).toHaveLength(1)
  expect(screen.queryByText("Earlier saved value")).toBeNull()
  await userEvent.click(
    screen.getByRole("button", { name: "See all 3 changes" }),
  )
  expect(screen.getByText("Unknown user")).toBeTruthy()
  expect(document.querySelectorAll(".history-day")).toHaveLength(2)
  await userEvent.click(
    screen.getByRole("button", { name: "Technical details" }),
  )
  expect(screen.getByText("old-id")).toBeTruthy()
  expect(screen.getByText("new-id")).toBeTruthy()
  expect(screen.getByText("latest", { selector: "dd" })).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Show the latest 2" }),
  )
  expect(document.querySelectorAll(".history-event")).toHaveLength(2)
})

test("history renders exact field units, empty values and human fallbacks without hiding raw events", async () => {
  vi.mocked(getCaseHistory).mockResolvedValue([
    event("detail", {
      changes: {
        approved_hours: { old: null, new: "5.50" },
        agreed_rate: { old: "", new: "100.00" },
        work_start_date: { old: "2026-11-12", new: "2026-11-13" },
        action_deadline: { old: undefined, new: "2026-11-13T04:00:00Z" },
        owner_user_id: { old: "gone", new: "unknown" },
        payroll_cycle_id: { old: null, new: 5 },
        custom_count: { old: 0, new: 2 },
        expected_payment_date_source: {
          old: null,
          new: "**Client confirmed**",
        },
      },
    }),
  ])
  render(<CaseHistory id={12} version={1} message={message} />)
  expect(await screen.findByText("5.50 hrs")).toBeTruthy()
  expect(screen.getByText("$100.00/hr")).toBeTruthy()
  expect(screen.getAllByText("Former colleague")).toHaveLength(2)
  expect(screen.getAllByText("Not selected")).toHaveLength(2)
  expect(
    screen.getByText("Client confirmed", { selector: "strong" }),
  ).toBeTruthy()
})

test("resolved blockers retain the description recorded before the resolution", async () => {
  vi.mocked(getCaseHistory).mockResolvedValue([
    event("resolved", {
      event_type: "case.blocker_resolved",
      changes: { blocker_resolved: { old: false, new: true } },
      reason: "Confirmed with payroll",
      details: {
        blocker_id: 7,
        evidence_reference: "https://example.test/evidence/7",
      },
    }),
    event("changed", {
      changes: {
        blocker_description: { old: "Original issue", new: "Updated issue" },
      },
      details: { blocker_id: 7 },
    }),
    event("created", {
      event_type: "case.blocker_created",
      changes: { blocker_description: { old: null, new: "Original issue" } },
      details: { blocker_id: 7 },
    }),
  ])
  render(<CaseHistory id={12} version={1} message={message} />)
  await screen.findByText("Confirmed with payroll")
  const resolved = document.querySelector(".history-event")!
  expect(resolved.querySelector("blockquote")?.textContent).toBe(
    "Updated issue",
  )
  expect(
    within(resolved as HTMLElement)
      .getByRole("link")
      .getAttribute("rel"),
  ).toBe("noopener noreferrer")
})

test.each([
  [
    "case.blocker_review_requested",
    {},
    "Resolution submitted for Supervisor review",
  ],
  [
    "case.blocker_resolution_withdrawn",
    {},
    "Resolution request withdrawn by its submitter",
  ],
  [
    "case.blocker_reviewed",
    { resolution_status: "approved" },
    "Resolution approved by Supervisor",
  ],
  [
    "case.blocker_reviewed",
    { resolution_status: "changes_requested" },
    "Supervisor requested changes",
  ],
] as const)(
  "review event %s retains the decision wording",
  async (type, details, title) => {
    vi.mocked(getCaseHistory).mockResolvedValue([
      event("review", { event_type: type, details }),
    ])
    render(<CaseHistory id={12} version={1} message={message} />)
    expect(await screen.findByText(title)).toBeTruthy()
  },
)

test("outcome notes expand without interpreting a plain note or unsafe evidence as executable markup", async () => {
  const note = "Reviewed original evidence. ".repeat(10)
  vi.mocked(getCaseHistory).mockResolvedValue([
    event("outcome", {
      event_type: "case.outcome_recorded",
      reason: "**keep these literal marks**",
      details: {
        source: "Payroll",
        reference: "Ref-1",
        note,
        note_format: "plain",
        evidence_reference: "javascript:alert(1)",
        custom: 0,
      },
    }),
  ])
  render(<CaseHistory id={12} version={1} message={message} />)
  await screen.findByText("Payroll")
  expect(screen.getByText("**keep these literal marks**")).toBeTruthy()
  expect(screen.queryByRole("link")).toBeNull()
  const disclosure = document.querySelector<HTMLDetailsElement>(
    ".history-note-expand",
  )!
  disclosure.open = true
  fireEvent(disclosure, new Event("toggle"))
  await waitFor(() =>
    expect(within(disclosure).getByText("Show less")).toBeTruthy(),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Technical details" }),
  )
  expect(screen.getByText("custom", { selector: "dt" })).toBeTruthy()
})

test.each([
  ["Requested", ["created", "detail"]],
  ["Approved", ["approved", "payroll"]],
  ["Paid", []],
] as const)(
  "saved %s stage includes only its relevant confirmations",
  async (stage, expected) => {
    vi.mocked(getCaseHistory).mockResolvedValue([
      event("created", { event_type: "case.created" }),
      event("detail", { changes: { approved_hours: { old: null, new: "4" } } }),
      event("approved", {
        changes: { stage: { old: "Requested", new: "Approved" } },
      }),
      event("payroll", { event_type: "case.payroll_cycle_selected" }),
    ])
    render(<CaseHistory id={12} version={1} message={message} stage={stage} />)
    await waitFor(() =>
      expect(screen.queryByText("Loading history…")).toBeNull(),
    )
    if (!expected.length)
      expect(screen.getByText("No saved entries for this stage.")).toBeTruthy()
    else {
      await userEvent.click(
        screen.getByRole("button", { name: "Technical details" }),
      )
      const ids = Array.from(
        document.querySelectorAll(".history-technical"),
      ).map((item) => item.lastElementChild?.textContent)
      expect(ids).toEqual(expected.map((id) => `Event ID${id}`))
    }
  },
)
