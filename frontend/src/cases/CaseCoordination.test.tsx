// @vitest-environment jsdom
import { useState } from "react"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import CaseCoordination from "./CaseCoordination.tsx"
import {
  completeCaseAction,
  editCaseAction,
  getCase,
  getCaseActions,
  getCaseHistory,
  getTransferRecipients,
  recordCaseAction,
  transferCase,
  type CaseAction,
  type CaseRecord,
  type HistoryEvent,
} from "../api/caseDetails.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import { ApiError } from "../api/http.ts"
import { caseRecord, deferred } from "../test/fixtures.ts"
vi.mock("../api/caseDetails.ts", () => ({
  completeCaseAction: vi.fn(),
  editCaseAction: vi.fn(),
  getCase: vi.fn(),
  getCaseActions: vi.fn(),
  getCaseHistory: vi.fn(),
  getTransferRecipients: vi.fn(),
  recordCaseAction: vi.fn(),
  transferCase: vi.fn(),
}))
vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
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
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  ),
}))
vi.mock("../ui/RichNote.tsx", () => ({
  NoteContent: ({ value }: { value: string }) => <span>{value}</span>,
}))
const action = (patch: Partial<CaseAction> = {}): CaseAction =>
  ({
    id: 7,
    case_id: 12,
    case_version: 1,
    description: "Ask Payroll for evidence",
    deadline: null,
    deadline_source: null,
    status: "open",
    responsible_user_id: "owner",
    responsible_display_name: "Case owner",
    created_at: "2026-11-14T00:00:00Z",
    updated_at: "2026-11-14T00:00:00Z",
    completed_at: null,
    completion_note: null,
    ...patch,
  }) as CaseAction
const auth = (capabilities = ["operations", "case_supervisor"]) =>
  ({
    identity: { user: { id: "ops" }, capabilities },
  }) as ReturnType<typeof useOptionalAuth>
const apiError = (status: number, fields: Record<string, string> = {}) =>
  new ApiError(status, "FAILED", "Request failed", fields, undefined, {})
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(useOptionalAuth).mockReturnValue(auth())
  vi.mocked(getCase).mockResolvedValue({ ...caseRecord(), version: 2 })
  vi.mocked(getCaseActions).mockResolvedValue([])
  vi.mocked(getCaseHistory).mockResolvedValue([])
  vi.mocked(getTransferRecipients).mockResolvedValue([
    { user_id: "next", display_name: "Next owner", active: true },
    { user_id: "unnamed", display_name: null, active: true },
    { user_id: "inactive", display_name: "Inactive", active: false },
    { user_id: "owner", display_name: "Current owner", active: true },
  ] as Awaited<ReturnType<typeof getTransferRecipients>>)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
function Panel({
  initial = caseRecord(),
  locked = false,
}: {
  initial?: CaseRecord
  locked?: boolean
}) {
  const [record, setRecord] = useState(initial)
  return (
    <CaseCoordination record={record} locked={locked} onRecord={setRecord} />
  )
}
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } })
const save = () => fireEvent.submit(screen.getByRole("form"))
async function open(
  mode: "action" | "complete" | "transfer" = "action",
  existing = false,
) {
  await waitFor(() => expect(getCaseActions).toHaveBeenCalled())
  await act(async () => {})
  fireEvent.click(
    screen.getByRole("button", {
      name:
        mode === "action"
          ? existing
            ? "Edit next action"
            : "Record next action"
          : mode === "complete"
            ? "Complete next action"
            : "Transfer case",
    }),
  )
}
const fill = () =>
  change("Action description", "  Ask HR for the approved evidence  ")
const saved = () =>
  screen.findByText(
    "Change recorded. The Case stage and payment difference are unchanged.",
  )

test("records the next action with trimmed text and no invented deadline", async () => {
  render(<Panel />)
  await open()
  fill()
  save()
  await saved()
  expect(recordCaseAction).toHaveBeenCalledWith(12, {
    expected_version: 1,
    description: "Ask HR for the approved evidence",
    deadline: null,
    deadline_source: null,
  })
  expect(screen.queryByRole("form")).toBeNull()
})
test("edits the current action with an explicit sourced deadline", async () => {
  render(<Panel initial={{ ...caseRecord(), current_action: action() }} />)
  await open("action", true)
  change("Action description", "Edited")
  change("Action deadline", "2026-11-20T12:30")
  change("Deadline source", "  Payroll calendar  ")
  save()
  await saved()
  expect(editCaseAction).toHaveBeenCalledWith(
    12,
    7,
    expect.objectContaining({
      description: "Edited",
      deadline: expect.stringContaining("2026-11-20"),
      deadline_source: "Payroll calendar",
    }),
  )
})
test.each(["", "  Completed with source  "])(
  "completes an action and retains optional note %s",
  async (note) => {
    render(<Panel initial={{ ...caseRecord(), current_action: action() }} />)
    await open("complete")
    change("Completion note", note)
    save()
    await saved()
    expect(completeCaseAction).toHaveBeenCalledWith(12, 7, {
      expected_version: 1,
      note: note.trim() || null,
    })
  },
)
test("handover validates owner and reason, excludes inactive/current colleagues, and retains the selected identity", async () => {
  render(<Panel />)
  await open("transfer")
  save()
  expect(
    screen.getByText("Choose an active Operations colleague.", {
      selector: "span",
    }),
  ).toBeTruthy()
  expect(transferCase).not.toHaveBeenCalled()
  expect(screen.queryByRole("option", { name: "Inactive" })).toBeNull()
  expect(screen.queryByRole("option", { name: "Current owner" })).toBeNull()
  expect(
    screen.getByRole("option", { name: "Operations colleague" }),
  ).toBeTruthy()
  change("New owner", "next")
  change("Handover reason", "  Cover annual leave  ")
  save()
  await saved()
  expect(transferCase).toHaveBeenCalledWith(12, {
    expected_version: 1,
    new_owner_user_id: "next",
    reason: "Cover annual leave",
  })
})
test("paired deadline/source validation keeps the next action draft for correction", async () => {
  render(<Panel />)
  await open()
  save()
  expect(recordCaseAction).not.toHaveBeenCalled()
  fill()
  change("Action deadline", "2026-11-20T12:30")
  save()
  expect(screen.getByText("Say where this deadline comes from.")).toBeTruthy()
  change("Action deadline", "")
  change("Deadline source", "Approved memo")
  save()
  expect(
    screen.getByText("Enter the deadline this source refers to."),
  ).toBeTruthy()
  change("Deadline source", "")
  save()
  await saved()
})
test.each([null, new Error("History unavailable")])(
  "action history loading failure has an explicit retry",
  async (cause) => {
    vi.mocked(getCaseActions).mockRejectedValueOnce(cause)
    render(<Panel />)
    await screen.findByRole("alert")
    expect(screen.getByText("Transfer case")).toHaveProperty("disabled", true)
    fireEvent.click(screen.getByText("Retry action history"))
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  },
)
test.each(["resolve", "reject"] as const)(
  "late history %s from an unmounted case is ignored",
  async (outcome) => {
    const pending = deferred<CaseAction[]>()
    vi.mocked(getCaseActions).mockReturnValue(pending.promise)
    const view = render(<Panel />)
    const signal = vi.mocked(getCaseActions).mock.calls[0][1]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (outcome === "resolve") pending.resolve([])
      else pending.reject("late")
      await pending.promise.catch(() => {})
    })
  },
)
test.each(["operations", "preview", "readonly"] as const)(
  "role %s keeps handover behind supervisor access",
  async (role) => {
    vi.mocked(useOptionalAuth).mockReturnValue(
      role === "preview"
        ? null
        : auth(role === "operations" ? ["operations"] : []),
    )
    render(<Panel />)
    await open()
    expect(screen.queryByText("Transfer case")).toBeNull()
    fill()
    save()
    if (role === "readonly") {
      expect(recordCaseAction).not.toHaveBeenCalled()
    } else await saved()
    expect(getTransferRecipients).not.toHaveBeenCalled()
  },
)
test.each(["locked", "revoked_transfer", "stale", "pending"] as const)(
  "cannot submit coordination change when %s",
  async (fault) => {
    const pending = deferred<Awaited<ReturnType<typeof recordCaseAction>>>()
    vi.mocked(recordCaseAction).mockReturnValue(pending.promise)
    const props = { record: caseRecord(), onRecord: vi.fn(), locked: false }
    const view = render(<CaseCoordination {...props} />)
    await open(fault === "revoked_transfer" ? "transfer" : "action")
    if (fault === "revoked_transfer") {
      change("New owner", "next")
      change("Handover reason", "Cover shift")
      vi.mocked(useOptionalAuth).mockReturnValue(auth(["operations"]))
      view.rerender(<CaseCoordination {...props} />)
    } else fill()
    if (fault === "locked")
      view.rerender(<CaseCoordination {...props} locked />)
    if (fault === "stale")
      view.rerender(
        <CaseCoordination
          {...props}
          record={{ ...caseRecord(), version: 2 }}
        />,
      )
    save()
    save()
    expect(recordCaseAction).toHaveBeenCalledTimes(fault === "pending" ? 1 : 0)
    expect(transferCase).not.toHaveBeenCalled()
    await act(async () => pending.resolve(action()))
  },
)
test("renders completed action history, sourced deadlines and server anchored overdue state", async () => {
  vi.mocked(getCaseActions).mockResolvedValue([
    action({
      status: "completed",
      responsible_display_name: null,
      completion_note: "Evidence checked",
      completed_at: "2026-11-14T01:00:00Z",
    }),
    action({ id: 8, status: "completed", description: "Earlier follow-up" }),
    action({ id: 9 }),
  ])
  const active = action({
    deadline: "2026-11-12T00:00:00Z",
    deadline_source: "Calendar",
    due_state: "due",
    due_evaluation: { evaluated_at: "2026-11-14T00:00:00Z" },
  } as Partial<CaseAction>)
  render(<Panel initial={{ ...caseRecord(), current_action: active }} />)
  await screen.findByText("Completed action history (2)")
  expect(screen.getByText(/Overdue ·/)).toBeTruthy()
  expect(screen.getByText("Calendar")).toBeTruthy()
  expect(
    screen.getByText("Responsible at completion: Former colleague", {
      exact: false,
    }),
  ).toBeTruthy()
  expect(screen.getByText("Evidence checked")).toBeTruthy()
})
test("monotonic deadline refresh updates due state without trusting changed wall-clock time", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] })
  const now = vi.spyOn(performance, "now").mockReturnValue(0)
  render(
    <Panel
      initial={{
        ...caseRecord(),
        current_action: action({
          deadline: "2026-11-14T00:00:05Z",
          due_evaluation: { evaluated_at: "2026-11-14T00:00:00Z" },
        } as Partial<CaseAction>),
      }}
    />,
  )
  await act(async () => {})
  now.mockReturnValue(15_000)
  act(() => vi.advanceTimersByTime(15_000))
  expect(screen.getByText(/Overdue ·/)).toBeTruthy()
  expect(recordCaseAction).not.toHaveBeenCalled()
})
test("a definite validation rejection permits an edited action retry", async () => {
  vi.mocked(recordCaseAction).mockRejectedValueOnce(
    apiError(422, { description: "Too long" }),
  )
  render(<Panel />)
  await open()
  fill()
  save()
  await screen.findByText("Request failed")
  expect(screen.queryByText("Review latest Case")).toBeNull()
  change("Action description", "Corrected")
  save()
  await saved()
})
test.each([apiError(409), apiError(403), null])(
  "unknown or conflicted action preserves draft until latest state is reviewed",
  async (cause) => {
    vi.mocked(recordCaseAction).mockRejectedValue(cause)
    render(<Panel />)
    await open()
    fill()
    save()
    await screen.findByText("Review latest Case")
    save()
    expect(recordCaseAction).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByText("Review latest Case"))
    await screen.findByText("Saved state and your draft")
    if (cause instanceof ApiError && cause.status === 403) {
      expect(screen.queryByText("Keep draft and continue editing")).toBeNull()
    } else {
      fireEvent.click(screen.getByText("Keep draft and continue editing"))
      vi.mocked(recordCaseAction).mockResolvedValue(action())
      save()
      await saved()
      expect(recordCaseAction).toHaveBeenLastCalledWith(
        12,
        expect.objectContaining({ expected_version: 2 }),
      )
    }
  },
)
test("a confirmed action write followed by missing Case refresh remains uncertain", async () => {
  vi.mocked(getCase).mockRejectedValue(null)
  render(<Panel />)
  await open()
  fill()
  save()
  await screen.findByText("Could not confirm the change.")
  expect(screen.getByText("Review latest Case")).toBeTruthy()
  save()
  expect(recordCaseAction).toHaveBeenCalledOnce()
})
test("cancelling an uncertain draft and opening handover restores the original action instead", async () => {
  vi.mocked(recordCaseAction).mockRejectedValue(new Error("Unknown"))
  render(<Panel />)
  await open()
  fill()
  save()
  await screen.findByText("Review latest Case")
  fireEvent.click(screen.getByText("Cancel"))
  await open("transfer")
  expect(screen.getByRole("form", { name: "Next action" })).toBeTruthy()
  expect(
    screen.getByText(
      "Review the previous save outcome before starting another change. Your draft is kept.",
    ),
  ).toBeTruthy()
  fireEvent.click(screen.getByText("Review latest Case"))
  await screen.findByText("Discard this draft")
  fireEvent.click(screen.getByText("Discard this draft"))
  await open()
  expect(screen.getByLabelText("Action description")).toHaveProperty(
    "value",
    "",
  )
})
test.each(["action_rows", "history_rows", "error", "unknown"] as const)(
  "latest state review refuses %s inconsistencies",
  async (fault) => {
    vi.mocked(recordCaseAction).mockRejectedValue(new Error("Unknown"))
    render(<Panel />)
    await open()
    fill()
    save()
    await screen.findByText("Review latest Case")
    if (fault === "action_rows")
      vi.mocked(getCaseActions).mockResolvedValue([action({ case_version: 3 })])
    if (fault === "history_rows")
      vi.mocked(getCaseHistory).mockResolvedValue([
        { case_version: 3 } as HistoryEvent,
      ])
    if (fault === "error" || fault === "unknown")
      vi.mocked(getCase).mockRejectedValue(
        fault === "error" ? new Error("Refresh failed") : null,
      )
    fireEvent.click(screen.getByText("Review latest Case"))
    await screen.findByText(
      /The Case changed while loading|Refresh failed|Could not refresh the Case/,
    )
    expect(screen.queryByText("Saved state and your draft")).toBeNull()
  },
)

const historic = (
  type: string,
  changes: HistoryEvent["changes"],
  details: HistoryEvent["details"] = {},
  extra: Partial<HistoryEvent> = {},
): HistoryEvent =>
  ({
    event_type: type,
    case_version: 2,
    actor_user_id: "ops",
    changes,
    details,
    reason: "Cover shift",
    ...extra,
  }) as HistoryEvent
test.each([
  "new_saved",
  "new_history",
  "edit_saved",
  "edit_history",
  "complete",
  "transfer_saved",
  "transfer_history",
] as const)(
  "recovery recognises original %s change and prevents a duplicate",
  async (mode) => {
    const existing = mode.startsWith("edit") || mode === "complete"
    const initial = {
      ...caseRecord(),
      ...(existing ? { current_action: action() } : {}),
    }
    vi.mocked(recordCaseAction).mockRejectedValue(new Error("Unknown"))
    vi.mocked(editCaseAction).mockRejectedValue(new Error("Unknown"))
    vi.mocked(completeCaseAction).mockRejectedValue(new Error("Unknown"))
    vi.mocked(transferCase).mockRejectedValue(new Error("Unknown"))
    render(<Panel initial={initial} />)
    await open(
      mode.startsWith("transfer")
        ? "transfer"
        : mode === "complete"
          ? "complete"
          : "action",
      existing,
    )
    if (mode.startsWith("transfer")) {
      change("New owner", "next")
      change("Handover reason", "Cover shift")
    } else if (mode === "complete") change("Completion note", "Done")
    else fill()
    save()
    await screen.findByText("Review latest Case")
    const latest = { ...initial, version: 2 }
    if (mode === "new_saved")
      latest.current_action = action({
        description: "Ask HR for the approved evidence",
      })
    if (mode === "edit_saved")
      vi.mocked(getCaseActions).mockResolvedValue([
        action({ description: "Ask HR for the approved evidence" }),
      ])
    if (mode === "complete")
      vi.mocked(getCaseActions).mockResolvedValue([
        action({ status: "completed", completion_note: "Done" }),
      ])
    if (mode === "transfer_saved") latest.owner_user_id = "next"
    if (mode === "new_history" || mode === "edit_history")
      vi.mocked(getCaseHistory).mockResolvedValue([
        historic("case.unrelated", {}, {}),
        historic(
          mode === "new_history"
            ? "case.action_recorded"
            : "case.action_updated",
          {
            action_description: {
              old: null,
              new: "Ask HR for the approved evidence",
            },
          },
          { action_id: 7 },
        ),
      ])
    if (mode === "transfer_history")
      vi.mocked(getCaseHistory).mockResolvedValue([
        historic("case.owner_transferred", {
          owner_user_id: { old: "owner", new: "next" },
        }),
      ])
    vi.mocked(getCase).mockResolvedValue(latest)
    fireEvent.click(screen.getByText("Review latest Case"))
    await screen.findByText(
      "This change is already reflected in the saved state or history. No repeat submission is needed.",
    )
    fireEvent.click(screen.getByText("Close reviewed change"))
    expect(screen.queryByRole("form")).toBeNull()
  },
)
test("completion cannot resume when another colleague has replaced the current action", async () => {
  vi.mocked(completeCaseAction).mockRejectedValue(new Error("Unknown"))
  render(<Panel initial={{ ...caseRecord(), current_action: action() }} />)
  await open("complete")
  save()
  await screen.findByText("Review latest Case")
  vi.mocked(getCase).mockResolvedValue({
    ...caseRecord(),
    version: 2,
    current_action: action({ id: 8 }),
  })
  fireEvent.click(screen.getByText("Review latest Case"))
  await screen.findByText("Saved state and your draft")
  expect(screen.queryByText("Keep draft and continue editing")).toBeNull()
  expect(screen.getAllByText("Not found").length).toBeGreaterThan(0)
})
test.each(["save-success", "save-error", "refresh-success", "refresh-error"])(
  "unmount ignores late %s",
  async (outcome) => {
    const pending = deferred<CaseRecord>()
    const view = render(<Panel />)
    await open()
    fill()
    if (outcome.startsWith("refresh")) {
      vi.mocked(recordCaseAction).mockRejectedValue(new Error("Unknown"))
      save()
      await screen.findByText("Review latest Case")
      vi.mocked(getCase).mockReturnValue(pending.promise)
      fireEvent.click(screen.getByText("Review latest Case"))
      fireEvent.click(screen.getByText("Review latest Case"))
    } else {
      vi.mocked(getCase).mockReturnValue(pending.promise)
      save()
      await waitFor(() => expect(getCase).toHaveBeenCalledOnce())
    }
    view.unmount()
    await act(async () => {
      if (outcome.endsWith("success"))
        pending.resolve({ ...caseRecord(), version: 2 })
      else pending.reject("late")
      await pending.promise.catch(() => {})
    })
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
