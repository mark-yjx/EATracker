// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import CaseAvailabilityPanel from "./CaseAvailabilityPanel.tsx"
import CasePhase2Boundary from "./CasePhase2Boundary.tsx"
import { Phase2Provider } from "./Phase2Provider.tsx"
import type { CaseAvailability, Phase2Services } from "./contracts.ts"
import { caseRecord, deferred } from "../test/fixtures.ts"
import { mockNativeDialog } from "../test/dialogEnvironment.ts"
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({ label, value, onChange, disabled }: any) => (
    <textarea
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  ),
}))
vi.mock("../reconciliation/LiveReconciliation.tsx", () => ({
  default: () => <p>Retained payments</p>,
}))
vi.mock("../cases/CaseHistory.tsx", () => ({
  default: () => <p>Retained history</p>,
}))
vi.mock("../cases/CommentsPanel.tsx", () => ({
  default: () => <p>Read-only comments</p>,
}))
vi.mock("./RetainedCaseRecords.tsx", () => ({
  default: () => <p>Retained records</p>,
}))
vi.mock("./DelayDetailsPanel.tsx", () => ({
  default: ({ onRecord }: any) => (
    <button onClick={() => onRecord(caseRecord())}>
      Read-only delay details
    </button>
  ),
}))
vi.mock("./ReviewDecisionPanel.tsx", () => ({
  default: () => <p>Current review decision</p>,
}))
const availability = (
  patch: Partial<CaseAvailability> = {},
): CaseAvailability => ({
  caseId: 12,
  version: 1,
  state: "active",
  originalStage: "Approved",
  deprecatedAt: null,
  deprecatedBy: null,
  reason: null,
  permissions: { canDeprecate: true, canRestore: true },
  ...patch,
})
const apiFor = (): Phase2Services => ({
  getAvailability: vi.fn().mockResolvedValue(availability()),
  deprecate: vi
    .fn()
    .mockResolvedValue(availability({ state: "deprecated", version: 2 })),
  restore: vi.fn().mockResolvedValue(availability({ version: 2 })),
  getReviewConfiguration: vi.fn(),
  saveReviewConfiguration: vi.fn(),
  getReviewEvaluation: vi
    .fn()
    .mockResolvedValue({
      caseId: 12,
      caseVersion: 1,
      configurationVersion: 1,
      decision: "required",
      explanation: "Independent review",
      evaluatedAmount: "100",
      currency: "AUD",
      independentReviewer: true,
    }),
})
beforeEach(() => {
  vi.resetAllMocks()
  mockNativeDialog()
  sessionStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
function Harness({
  api,
  initial = availability(),
  locked = false,
}: {
  api: Phase2Services
  initial?: CaseAvailability
  locked?: boolean
}) {
  const [value, setValue] = useState(initial)
  return (
    <CaseAvailabilityPanel
      value={value}
      services={api}
      onChange={setValue}
      locked={locked}
    />
  )
}
function archive(reason = "Reviewed duplicate") {
  fireEvent.click(screen.getByRole("button", { name: "Mark as archived" }))
  fireEvent.change(screen.getByLabelText("Reason for archiving"), {
    target: { value: reason },
  })
  fireEvent.submit(screen.getByRole("form", { name: "Confirm Case archiving" }))
}
function restore(reason = "Reviewed restoration") {
  fireEvent.click(screen.getByRole("button", { name: "Restore Case" }))
  fireEvent.change(screen.getByLabelText("Reason for Restore"), {
    target: { value: reason },
  })
  fireEvent.submit(screen.getByRole("form", { name: "Confirm Case Restore" }))
}
test.each(["", "x".repeat(1001)])(
  "archiving rejects missing or overlong reasons",
  (reason) => {
    const api = apiFor()
    render(<Harness api={api} />)
    archive(reason)
    expect(screen.getByRole("alert").textContent).toContain("within 1,000")
    expect(api.deprecate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(screen.queryByRole("form")).toBeNull()
  },
)
test.each([
  "wrong-case",
  "wrong-state",
  "old-version",
  "bad-receipt",
  "unknown-error",
])(
  "unconfirmed archive %s keeps the original reason for retry",
  async (problem) => {
    const api = apiFor()
    if (problem === "unknown-error")
      vi.mocked(api.deprecate).mockRejectedValueOnce(null)
    else
      vi.mocked(api.deprecate).mockResolvedValueOnce(
        problem === "bad-receipt"
          ? { id: 13, deprecated: true }
          : availability({
              caseId: problem === "wrong-case" ? 13 : 12,
              state: problem === "wrong-state" ? "active" : "deprecated",
              version: problem === "old-version" ? 1 : 2,
            }),
      )
    render(<Harness api={api} />)
    archive()
    await screen.findByText(/The result is unconfirmed/)
    expect(
      (screen.getByLabelText("Reason for archiving") as HTMLTextAreaElement)
        .value,
    ).toBe("Reviewed duplicate")
    const first = vi.mocked(api.deprecate).mock.calls[0]
    fireEvent.click(
      screen.getByRole("button", { name: "Retry same archiving" }),
    )
    await screen.findByText(
      "Case marked Archived. Its original stage, evidence and Update history are retained.",
    )
    expect(vi.mocked(api.deprecate).mock.calls[1]).toEqual(first)
  },
)
test("minimal archive receipt hides formerly editable details and acknowledges exactly once", async () => {
  const api = apiFor()
  const acknowledged = vi.fn()
  vi.mocked(api.deprecate).mockResolvedValue({ id: 12, deprecated: true })
  render(
    <CaseAvailabilityPanel
      value={availability()}
      services={api}
      onChange={vi.fn()}
      onAcknowledged={acknowledged}
    />,
  )
  archive()
  await screen.findByRole("heading", { name: "Case marked Archived" })
  expect(acknowledged).toHaveBeenCalledOnce()
  expect(screen.queryByRole("form")).toBeNull()
})
test.each(["active", "deprecated", "wrong-case", "error", "unknown"])(
  "status recovery checks authoritative %s result",
  async (problem) => {
    const api = apiFor()
    vi.mocked(api.deprecate).mockRejectedValueOnce(new Error("Lost receipt"))
    if (problem === "error" || problem === "unknown")
      vi.mocked(api.getAvailability).mockRejectedValue(
        problem === "error" ? new Error("Status unavailable") : null,
      )
    else
      vi.mocked(api.getAvailability).mockResolvedValue(
        availability({
          caseId: problem === "wrong-case" ? 99 : 12,
          state: problem === "deprecated" ? "deprecated" : "active",
        }),
      )
    render(<Harness api={api} />)
    archive()
    await screen.findByText(/The result is unconfirmed/)
    fireEvent.click(screen.getByRole("button", { name: "Check latest status" }))
    if (problem === "active") {
      await screen.findByText(
        "Latest status loaded. Review it before submitting again.",
      )
      fireEvent.submit(
        screen.getByRole("form", { name: "Confirm Case archiving" }),
      )
      await waitFor(() => expect(api.deprecate).toHaveBeenCalledTimes(2))
      expect(vi.mocked(api.deprecate).mock.calls[1][1].submissionId).not.toBe(
        vi.mocked(api.deprecate).mock.calls[0][1].submissionId,
      )
    } else if (problem === "deprecated") {
      await screen.findByText(
        "The Case is Archived. Its original stage, evidence and Update history are retained.",
      )
      expect(screen.queryByRole("form")).toBeNull()
    } else {
      await screen.findByText(
        problem === "wrong-case"
          ? "The response belongs to another Case."
          : problem === "error"
            ? "Status unavailable"
            : "The latest status could not be loaded.",
      )
      expect(api.deprecate).toHaveBeenCalledOnce()
    }
  },
)
test("restore requires a reason and cancel does not write", () => {
  const api = apiFor()
  render(<Harness api={api} initial={availability({ state: "deprecated" })} />)
  restore("")
  expect(screen.getByRole("alert").textContent).toBe(
    "Provide a reason for Restore.",
  )
  if (api.restore) expect(api.restore).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("form")).toBeNull()
})
test.each(["wrong-case", "wrong-state", "old-version", "error", "unknown"])(
  "restore %s never enables editing until status is checked",
  async (problem) => {
    const api = apiFor()
    if (problem === "error" || problem === "unknown")
      vi.mocked(api.restore!).mockRejectedValue(
        problem === "error" ? new Error("Restore failed") : null,
      )
    else
      vi.mocked(api.restore!).mockResolvedValue(
        availability({
          caseId: problem === "wrong-case" ? 13 : 12,
          state: problem === "wrong-state" ? "deprecated" : "active",
          version: problem === "old-version" ? 1 : 2,
        }),
      )
    render(
      <Harness api={api} initial={availability({ state: "deprecated" })} />,
    )
    restore()
    await screen.findByText(/The result is unconfirmed/)
    expect(
      screen
        .getByRole("button", { name: "Confirm Restore" })
        .matches(":disabled"),
    ).toBe(true)
    fireEvent.click(
      screen.getByRole("button", { name: "Retry same archiving" }),
    )
    expect(api.deprecate).not.toHaveBeenCalled()
  },
)
test("restore double submit sends one explicit reason and preserves the retained stage", async () => {
  const api = apiFor()
  const pending = deferred<CaseAvailability>()
  vi.mocked(api.restore!).mockReturnValue(pending.promise)
  render(<Harness api={api} initial={availability({ state: "deprecated" })} />)
  restore("  Reviewed restoration  ")
  fireEvent.submit(screen.getByRole("form", { name: "Confirm Case Restore" }))
  expect(api.restore).toHaveBeenCalledOnce()
  expect(vi.mocked(api.restore!).mock.calls[0][1]).toMatchObject({
    reason: "Reviewed restoration",
    expectedVersion: 1,
  })
  await act(async () => pending.resolve(availability({ version: 2 })))
  await screen.findByText(/Case restored. Reload to revalidate/)
  expect(screen.getByText("Approved")).toBeTruthy()
})
test.each(["locked", "permission", "unavailable"])(
  "restore is unavailable with %s",
  (problem) => {
    const api = apiFor()
    if (problem === "unavailable") delete api.restore
    render(
      <Harness
        api={api}
        locked={problem === "locked"}
        initial={availability({
          state: "deprecated",
          permissions: {
            canDeprecate: false,
            canRestore: problem !== "permission",
          },
        })}
      />,
    )
    if (problem === "locked")
      expect(
        screen
          .getByRole("button", { name: "Restore Case" })
          .matches(":disabled"),
      ).toBe(true)
    else
      expect(screen.queryByRole("button", { name: "Restore Case" })).toBeNull()
    if (api.restore) expect(api.restore).not.toHaveBeenCalled()
  },
)
function boundary(api: Phase2Services, props: Record<string, unknown> = {}) {
  return render(
    <Phase2Provider value={api}>
      <CasePhase2Boundary record={caseRecord()} {...props}>
        <button>Edit Case</button>
      </CasePhase2Boundary>
    </Phase2Provider>,
  )
}
test.each(["reject", "wrong-id", "wrong-stage"])(
  "Case boundary refuses %s availability data",
  async (problem) => {
    const api = apiFor()
    if (problem === "reject")
      vi.mocked(api.getAvailability).mockRejectedValue(null)
    else
      vi.mocked(api.getAvailability).mockResolvedValue(
        availability({
          caseId: problem === "wrong-id" ? 99 : 12,
          originalStage: problem === "wrong-stage" ? "Paid" : "Approved",
        }),
      )
    boundary(api)
    await screen.findByRole("heading", { name: "Case status unavailable" })
    expect(screen.queryByRole("button", { name: "Edit Case" })).toBeNull()
  },
)
test.each(["resolve", "reject"])(
  "late Case availability and review %s are ignored after unmount",
  async (mode) => {
    const api = apiFor()
    const pending = deferred<CaseAvailability>()
    const review = deferred<any>()
    vi.mocked(api.getAvailability).mockReturnValue(pending.promise)
    vi.mocked(api.getReviewEvaluation).mockReturnValue(review.promise)
    const { unmount } = boundary(api)
    expect(screen.getByText("Loading Case status…")).toBeTruthy()
    const signal = vi.mocked(api.getAvailability).mock.calls[0][1]
    unmount()
    await act(async () => {
      if (mode === "resolve") {
        pending.resolve(availability())
        review.resolve({})
      } else {
        pending.reject(null)
        review.reject(null)
      }
    })
    expect(signal.aborted).toBe(true)
  },
)
test("review read failures retry separately and closing returns control to the page", async () => {
  const api = apiFor()
  const close = vi.fn()
  vi.mocked(api.getReviewEvaluation).mockRejectedValue(null)
  boundary(api, { reviewOpen: true, onReviewClose: close })
  await screen.findByRole("heading", { name: "Additional review unavailable" })
  expect(screen.getByText("The request failed.")).toBeTruthy()
  vi.mocked(api.getReviewEvaluation).mockResolvedValue({
    caseId: 12,
    caseVersion: 1,
    configurationVersion: 1,
    decision: "required",
    explanation: "Reviewed",
    evaluatedAmount: null,
    currency: null,
    independentReviewer: true,
  })
  fireEvent.click(screen.getByRole("button", { name: "Retry review decision" }))
  await screen.findByText("Current review decision")
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh review decision" }),
  )
  await waitFor(() => expect(api.getReviewEvaluation).toHaveBeenCalledTimes(4))
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  )
  expect(close).toHaveBeenCalledOnce()
})
test.each(["full", "receipt"])(
  "Case boundary acknowledges %s archive result and removes editable children",
  async (mode) => {
    const api = apiFor()
    if (mode === "receipt")
      vi.mocked(api.deprecate).mockResolvedValue({ id: 12, deprecated: true })
    boundary(api, { reviewOpen: true })
    await screen.findByRole("button", { name: "Mark as archived" })
    archive()
    await screen.findByRole("heading", { name: "Case marked Archived" })
    expect(screen.queryByRole("button", { name: "Edit Case" })).toBeNull()
  },
)
test("archived live record preserves original detail evidence and restoration reopens through a fresh read", async () => {
  const api = apiFor()
  api.availabilityFromRecord = (record) =>
    availability({ state: "deprecated", version: record.version })
  const record = {
    ...caseRecord(),
    archived: true,
    work_start_date: "2026-11-01",
    work_end_date: "2026-11-02",
  }
  boundary(api, { record })
  await screen.findByText("Retained records")
  expect(screen.getByText("Read-only comments")).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", { name: "Read-only delay details" }),
  )
  restore()
  await screen.findByRole("heading", { name: "Case restored" })
  expect(screen.getByRole("link", { name: "Open restored Case" })).toBeTruthy()
  expect(api.getReviewEvaluation).not.toHaveBeenCalled()
})
