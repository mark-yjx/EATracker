// @vitest-environment jsdom
import type { FormEvent } from "react"
import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  calculateCase,
  listCalculations,
  listRules,
  type Calculation,
} from "../api/calculations.ts"
import {
  addBlocker,
  getCase,
  getCaseHistory,
  patchCase,
  updateBlocker,
  reviewBlocker,
  withdrawBlockerResolution,
  type CaseRecord,
  type HistoryEvent,
} from "../api/caseDetails.ts"
import { ApiError, NetworkError } from "../api/http.ts"
import { caseRecord, deferred } from "../test/fixtures.ts"
import { calculationFixture } from "../test/calculationFixture.ts"
import { useCalculations, useWorkflow } from "./useCaseActions.ts"
import {
  blankWorkflow,
  clearWorkflowDrafts,
  saveWorkflowDraft,
  type WorkflowDraft,
} from "./workflowDrafts.ts"
vi.mock("../api/calculations.ts", () => ({
  calculateCase: vi.fn(),
  listCalculations: vi.fn(),
  listRules: vi.fn(),
}))
vi.mock("../api/caseDetails.ts", () => ({
  addBlocker: vi.fn(),
  getCase: vi.fn(),
  getCaseHistory: vi.fn(),
  patchCase: vi.fn(),
  updateBlocker: vi.fn(),
  reviewBlocker: vi.fn(),
  withdrawBlockerResolution: vi.fn(),
}))
const options = () => ({ locked: false, onRecord: vi.fn(), notify: vi.fn() })
const blocked = (): CaseRecord => ({
  ...caseRecord(),
  is_blocked: true,
  open_blockers: [
    {
      id: 2,
      case_id: 12,
      description: "Missing evidence",
      kind: "ordinary",
      case_version: 1,
      created_by_user_id: "ops",
      created_at: "2026-11-14T00:00:00Z",
      updated_at: "2026-11-14T00:00:00Z",
      resolved_at: null,
      resolved_by_user_id: null,
      resolution_note: null,
      is_resolved: false,
    },
  ],
})
const draft = (
  action: WorkflowDraft["action"],
  patch: Partial<WorkflowDraft> = {},
): WorkflowDraft => ({
  ...blankWorkflow(1),
  action,
  blockerId: "2",
  description: "Verified blocker",
  note: "Checked original evidence",
  evidence: "Approved email",
  ...patch,
})
beforeEach(() => {
  vi.resetAllMocks()
  clearWorkflowDrafts()
  sessionStorage.clear()
  vi.mocked(listCalculations).mockResolvedValue([])
  vi.mocked(listRules).mockResolvedValue([])
  vi.mocked(getCase).mockResolvedValue(caseRecord())
  vi.mocked(getCaseHistory).mockResolvedValue([])
  vi.mocked(patchCase).mockResolvedValue(caseRecord())
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    queueMicrotask(() => callback(0))
    return 1
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.innerHTML = ""
})

test.each([null, new Error("Calculation read failed")])(
  "calculation loading failure can be refreshed",
  async (cause) => {
    vi.mocked(listCalculations).mockRejectedValueOnce(cause)
    const hook = renderHook(() => useCalculations(caseRecord(), options()))
    await waitFor(() =>
      expect(hook.result.current.error).toBe(
        cause instanceof Error
          ? cause.message
          : "Calculations could not be loaded.",
      ),
    )
    act(() => hook.result.current.refresh())
    await waitFor(() => expect(hook.result.current.results).toEqual([]))
    expect(hook.result.current.error).toBe("")
  },
)
test.each(["resolve", "reject"] as const)(
  "calculations abort old case reads and ignore late %s",
  async (outcome) => {
    const pending = deferred<Calculation[]>()
    vi.mocked(listCalculations).mockReturnValue(pending.promise)
    const hook = renderHook(() => useCalculations(caseRecord(), options()))
    const signal = vi.mocked(listCalculations).mock.calls[0][1]!
    hook.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (outcome === "resolve") pending.resolve([])
      else pending.reject("late")
      await pending.promise.catch(() => {})
    })
  },
)
test("calculation selection, replacement and stale inputs remain distinct", async () => {
  const first = calculationFixture(),
    older = { ...first, id: 1 }
  vi.mocked(listCalculations).mockResolvedValue([first, older])
  vi.mocked(calculateCase).mockResolvedValue({
    ...first,
    calculation_version: 2,
  })
  const hook = renderHook(({ record }) => useCalculations(record, options()), {
    initialProps: { record: caseRecord() },
  })
  await waitFor(() => expect(hook.result.current.latest?.id).toBe(2))
  act(() => hook.result.current.setSelected(1))
  expect(hook.result.current.current?.id).toBe(1)
  hook.rerender({ record: { ...caseRecord(), approved_hours: "11.00" } })
  expect(hook.result.current.stale).toBe(true)
  await act(() => hook.result.current.calculate())
  expect(hook.result.current.results).toHaveLength(2)
  expect(hook.result.current.selected).toBe(2)
})
test.each([
  null,
  new ApiError(409, "CONFLICT", "Changed", {}, undefined, {}),
  new ApiError(500, "FAILED", "Unknown", {}, undefined, {}),
  new ApiError(422, "INVALID", "Rejected", {}, undefined, {}),
])(
  "calculation failure freezes only unknown outcomes and conflicts",
  async (cause) => {
    vi.mocked(calculateCase).mockRejectedValue(cause)
    const hook = renderHook(() => useCalculations(caseRecord(), options()))
    await waitFor(() => expect(hook.result.current.results).toEqual([]))
    await act(() => hook.result.current.calculate())
    expect(hook.result.current.error).toBe(
      cause instanceof Error
        ? cause.message
        : "Calculation could not be saved.",
    )
    expect(hook.result.current.uncertain).toBe(
      cause instanceof ApiError && [409, 500].includes(cause.status),
    )
  },
)
test.each([null, new Error("Read failed")])(
  "calculation recovery requires successful current results",
  async (cause) => {
    vi.mocked(getCase).mockRejectedValue(cause)
    const hook = renderHook(() => useCalculations(caseRecord(), options()))
    await act(() => hook.result.current.readLatest())
    expect(hook.result.current.error).toBe(
      cause instanceof Error
        ? cause.message
        : "Could not read the latest results.",
    )
    expect(hook.result.current.review).toBe(false)
  },
)
test("workflow form focuses the requested action and reset removes its saved draft", async () => {
  document.body.innerHTML =
    '<div data-form="outcome"><textarea></textarea></div>'
  const hook = renderHook(() =>
    useWorkflow(caseRecord(), { ...options(), userId: "ops" }),
  )
  act(() => hook.result.current.openForm("outcome"))
  await act(async () => {})
  expect(document.activeElement?.tagName).toBe("TEXTAREA")
  act(() => hook.result.current.update({ source: "HR approval" }))
  expect(hook.result.current.draft.source).toBe("HR approval")
  const event = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  act(() => hook.result.current.reset())
  expect(hook.result.current.open).toBeNull()
})
test("restored stale draft needs review, and keeping it adopts the latest version without writing", async () => {
  saveWorkflowDraft("ops", 12, draft("outcome", { source: "HR", version: 1 }))
  const hook = renderHook(() =>
    useWorkflow({ ...caseRecord(), version: 3 }, {
      ...options(),
      userId: "ops",
    }),
  )
  const event = { preventDefault: vi.fn() } as unknown as FormEvent
  act(() => hook.result.current.submit(event))
  expect(patchCase).not.toHaveBeenCalled()
  expect(hook.result.current.stale).toBe(true)
  act(() => hook.result.current.keepDraft())
  expect(hook.result.current.draft.version).toBe(3)
  await act(() => hook.result.current.submit(event))
  expect(patchCase).toHaveBeenCalledWith(
    12,
    expect.objectContaining({
      expected_version: 3,
      outcome: expect.objectContaining({ source: "HR" }),
    }),
  )
})
test.each(["Paid", "Reconciled"])(
  "ordinary stage correction cannot reopen %s",
  async (stage) => {
    const hook = renderHook(() =>
      useWorkflow(
        { ...caseRecord(), stage, allowed_next_stages: ["Approved"] },
        { ...options(), userId: "ops" },
      ),
    )
    await act(() =>
      hook.result.current.perform(
        draft("stage", { stage: "Approved", reason: "Correction" }),
      ),
    )
    expect(hook.result.current.errors.stage).toContain(
      "authorised evidence/review",
    )
    expect(patchCase).not.toHaveBeenCalled()
  },
)
test("moving backward opens a reason form and then records the correction with optional outcome evidence", async () => {
  const opts = options()
  const hook = renderHook(() =>
    useWorkflow(
      {
        ...caseRecord(),
        stage: "Submitted to HR",
        allowed_next_stages: ["Approved"],
      },
      { ...opts, userId: "ops" },
    ),
  )
  act(() => hook.result.current.moveTo("Approved"))
  expect(hook.result.current.open).toBe("stage")
  await act(() => hook.result.current.perform(hook.result.current.draft))
  expect(hook.result.current.errors.reason).toBeTruthy()
  await act(() =>
    hook.result.current.perform({
      ...hook.result.current.draft,
      reason: "  Correct source  ",
      source: " HR memo ",
      reference: " R1 ",
      note: " Checked ",
    }),
  )
  expect(patchCase).toHaveBeenCalledWith(12, {
    expected_version: 1,
    stage: "Approved",
    reason: "Correct source",
    outcome: { source: "HR memo", reference: "R1", note: "Checked" },
  })
  expect(opts.notify).toHaveBeenCalledWith({
    message: "Moved back to Approved.",
  })
})
test("forward stage completion records the saved evidence message", async () => {
  const opts = options()
  const hook = renderHook(() =>
    useWorkflow(caseRecord(), { ...opts, userId: "ops" }),
  )
  await act(() =>
    hook.result.current.perform(
      draft("stage", {
        stage: "Submitted to HR",
        source: "HR",
        reference: "",
        note: "",
      }),
      { saved: "Evidence saved." },
    ),
  )
  expect(opts.notify).toHaveBeenCalledWith({
    message: "Evidence saved. Case moved to Submitted to HR.",
  })
  expect(patchCase).toHaveBeenCalledWith(
    12,
    expect.objectContaining({
      outcome: { source: "HR", reference: undefined, note: undefined },
    }),
  )
})
test.each([
  ["outcome", { source: "" }, "source"],
  ["add-blocker", { description: "" }, "description"],
  ["edit-blocker", { description: "", blockerId: "missing" }, "blockerId"],
  ["review-blocker", { note: "x".repeat(2001) }, "note"],
  ["withdraw-blocker", { note: "" }, "note"],
] as const)("validates %s before any write", async (action, patch, field) => {
  document.body.innerHTML =
    '<form data-form="test"><input aria-invalid="true"/></form>'
  const hook = renderHook(() =>
    useWorkflow(blocked(), { ...options(), userId: "ops" }),
  )
  await act(() => hook.result.current.perform(draft(action, { ...patch })))
  expect(hook.result.current.errors[field]).toBeTruthy()
  expect(patchCase).not.toHaveBeenCalled()
  expect(addBlocker).not.toHaveBeenCalled()
  expect(document.activeElement?.tagName).toBe("INPUT")
})
test.each([
  ["add-blocker", "Blocker added."],
  ["edit-blocker", "Blocker updated."],
  ["withdraw-blocker", "Request withdrawn. The blocker remains open."],
  ["review-blocker", "Resolution approved."],
  ["resolve-blocker", "Blocker resolved with evidence."],
] as const)(
  "records %s with stable identity and a confirmed full Case refresh",
  async (action, message) => {
    const opts = options()
    const hook = renderHook(() =>
      useWorkflow(blocked(), { ...opts, userId: "ops" }),
    )
    await act(() =>
      hook.result.current.perform(
        draft(action, { submissionId: "fixed-id", decision: "approve" }),
      ),
    )
    expect(opts.notify).toHaveBeenCalledWith({ message })
    expect(getCase).toHaveBeenCalledWith(12)
    if (action === "withdraw-blocker")
      expect(withdrawBlockerResolution).toHaveBeenCalledWith(
        12,
        2,
        expect.objectContaining({
          submission_id: "fixed-id",
          note_format: "markdown",
        }),
      )
    if (action === "edit-blocker")
      expect(updateBlocker).toHaveBeenCalledWith(12, 2, {
        expected_version: 1,
        description: "Verified blocker",
      })
    if (action === "add-blocker")
      expect(addBlocker).toHaveBeenCalledWith(
        12,
        expect.objectContaining({ description: "Verified blocker" }),
      )
  },
)
test.each(["request_changes", "business_exception"] as const)(
  "review outcome %s keeps the blocker open",
  async (scenario) => {
    const opts = options(),
      record = blocked()
    if (scenario === "business_exception")
      record.open_blockers[0].kind = "business_exception"
    const hook = renderHook(() =>
      useWorkflow(record, { ...opts, userId: "ops" }),
    )
    await act(() =>
      hook.result.current.perform(
        draft(
          scenario === "business_exception"
            ? "resolve-blocker"
            : "review-blocker",
          { decision: "request_changes", evidence: "", evidenceIds: ["file"] },
        ),
      ),
    )
    expect(opts.notify).toHaveBeenCalledWith({
      message:
        scenario === "business_exception"
          ? "Submitted for supervisor review. The blocker remains open."
          : "Changes requested. The blocker remains open.",
    })
  },
)
test.each(["locked", "pending"] as const)(
  "workflow refuses duplicate writes when %s",
  async (fault) => {
    const pending = deferred<CaseRecord>()
    vi.mocked(patchCase).mockReturnValue(pending.promise)
    const hook = renderHook(() =>
      useWorkflow(caseRecord(), {
        ...options(),
        locked: fault === "locked",
        userId: "ops",
      }),
    )
    let result: Promise<void> | undefined
    act(() => {
      result = hook.result.current.perform(draft("outcome", { source: "HR" }))
    })
    await act(() =>
      hook.result.current.perform(draft("outcome", { source: "HR" })),
    )
    expect(patchCase).toHaveBeenCalledTimes(fault === "pending" ? 1 : 0)
    await act(async () => {
      pending.resolve(caseRecord())
      await result
    })
  },
)
test.each([
  null,
  new ApiError(
    422,
    "INVALID",
    "Bad note",
    { note: "Invalid note" },
    undefined,
    {},
  ),
  new ApiError(409, "CONFLICT", "Changed", {}, undefined, {}),
  new ApiError(409, "CONFLICT", "Foreign", {}, undefined, {
    current: { ...caseRecord(99), version: 2 },
  }),
])(
  "preserves field and outcome errors without claiming success",
  async (cause) => {
    vi.mocked(patchCase).mockRejectedValue(cause)
    const hook = renderHook(() =>
      useWorkflow(caseRecord(), { ...options(), userId: "ops" }),
    )
    await act(() =>
      hook.result.current.perform(draft("outcome", { source: "HR" })),
    )
    expect(hook.result.current.error).toBe(
      cause instanceof Error ? cause.message : "The action could not be saved.",
    )
    expect(hook.result.current.uncertain).toBe(
      cause instanceof ApiError && cause.status === 409,
    )
    if (cause instanceof ApiError && cause.status === 422)
      expect(hook.result.current.errors.note).toBe("Invalid note")
  },
)
test.each(["forward", "backward"] as const)(
  "uncertain %s stage moves keep only authored corrections as a draft",
  async (mode) => {
    vi.mocked(patchCase).mockRejectedValue(new NetworkError())
    const hook = renderHook(() =>
      useWorkflow(
        {
          ...caseRecord(),
          allowed_next_stages: ["Requested", "Submitted to HR"],
        },
        { ...options(), userId: "ops" },
      ),
    )
    await act(() =>
      hook.result.current.perform(
        draft("stage", {
          stage: mode === "forward" ? "Submitted to HR" : "Requested",
          reason: mode === "forward" ? "" : "Correct record",
        }),
      ),
    )
    expect(hook.result.current.uncertain).toBe(true)
    expect(hook.result.current.open).toBe(mode === "forward" ? null : "stage")
  },
)
test("recovery recognises the retained submission identity in history and clears its draft", async () => {
  const opts = options()
  const hook = renderHook(() =>
    useWorkflow(blocked(), { ...opts, userId: "ops" }),
  )
  act(() =>
    hook.result.current.openForm("withdraw-blocker", {
      blockerId: "2",
      note: "Cancel request",
    }),
  )
  const id = hook.result.current.draft.submissionId
  vi.mocked(getCaseHistory).mockResolvedValue([
    { details: { submission_id: id } } as unknown as HistoryEvent,
  ])
  await act(() => hook.result.current.readLatest())
  expect(hook.result.current.open).toBeNull()
  expect(opts.notify).toHaveBeenCalledWith({
    message: "The original submission was saved. Review its entry in History.",
  })
})
test.each([null, new Error("History failed")])(
  "workflow recovery fails closed until both reads succeed",
  async (cause) => {
    vi.mocked(getCaseHistory).mockRejectedValue(cause)
    const hook = renderHook(() =>
      useWorkflow(caseRecord(), { ...options(), userId: "ops" }),
    )
    await act(() => hook.result.current.readLatest())
    expect(hook.result.current.error).toBe(
      cause instanceof Error
        ? cause.message
        : "Could not load the latest case.",
    )
  },
)
