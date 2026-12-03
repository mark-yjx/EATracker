// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import WorkflowPanel from "./WorkflowPanel.tsx"
import { blankWorkflow } from "./workflowDrafts.ts"
import type { Workflow } from "./useCaseActions.ts"
import type { Blocker } from "../api/caseDetails.ts"
import { caseRecord } from "../test/fixtures.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"

vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    disabled,
    error,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    disabled: boolean
    error?: string
  }) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {error}
    </label>
  ),
}))
vi.mock("../ui/RichNote.tsx", async (original) => ({
  ...(await original<typeof import("../ui/RichNote.tsx")>()),
  default: ({
    label,
    value,
    onChange,
    disabled,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    disabled: boolean
  }) => (
    <textarea
      aria-label={label}
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))
vi.mock("../ui/EvidencePicker.tsx", () => ({
  EvidenceList: ({ ids }: { ids: string[] }) => <p>{ids.join(",")}</p>,
  default: ({
    onChange,
    onBusyChange,
  }: {
    onChange: (ids: string[]) => void
    onBusyChange: (busy: boolean) => void
  }) => (
    <div>
      <button type="button" onClick={() => onChange(["evidence-1"])}>
        Select synthetic evidence
      </button>
      <button type="button" onClick={() => onBusyChange(true)}>
        Start upload
      </button>
      <button type="button" onClick={() => onBusyChange(false)}>
        Finish upload
      </button>
    </div>
  ),
}))
vi.mock("./BlockerReviewHistory.tsx", () => ({
  default: () => <p>Recorded blocker decisions</p>,
}))
let flow: Workflow
let record = caseRecord()
const blocker = (values: Partial<Blocker> = {}): Blocker => ({
  id: 5,
  case_id: 12,
  description: "Missing source record",
  created_by_user_id: "owner",
  created_at: "2026-11-13T00:00:00Z",
  updated_at: "2026-11-13T00:00:00Z",
  resolved_at: null,
  resolved_by_user_id: null,
  resolution_note: null,
  is_resolved: false,
  case_version: 1,
  ...values,
})
beforeEach(() => {
  vi.resetAllMocks()
  record = caseRecord()
  flow = ({
    draft: blankWorkflow(1),
    open: null,
    update: vi.fn(),
    openForm: vi.fn(),
    reset: vi.fn(),
    review: null,
    stale: false,
    keepDraft: vi.fn(),
    uncertain: false,
    busy: false,
    error: "",
    errors: {},
    submit: vi.fn((event) => event.preventDefault()),
    moveTo: vi.fn(),
    readLatest: vi.fn(),
    perform: vi.fn(),
  } as unknown as Workflow)
  vi.mocked(useOptionalAuth).mockReturnValue(null)
})
afterEach(cleanup)
function mount(part?: "stage" | "blockers", locked = false) {
  const onUnlock = vi.fn()
  const view = render(
    <WorkflowPanel
      record={record}
      flow={flow}
      locked={locked}
      onUnlock={onUnlock}
      part={part}
    />,
  )
  return { ...view, onUnlock }
}

test("stage actions use allowed transitions and open explicit outcome or blocker forms", () => {
  record.allowed_next_stages = ["Requested", "Submitted to HR"]
  mount()
  fireEvent.click(
    screen.getByRole("button", { name: "Move to Submitted to HR" }),
  )
  expect(flow.moveTo).toHaveBeenLastCalledWith("Submitted to HR")
  fireEvent.click(
    screen.getByRole("button", { name: "Move back to Requested" }),
  )
  expect(flow.moveTo).toHaveBeenLastCalledWith("Requested")
  fireEvent.click(screen.getByRole("button", { name: "Record outcome" }))
  expect(flow.openForm).toHaveBeenLastCalledWith("outcome")
  fireEvent.click(screen.getByRole("button", { name: "New blocker" }))
  expect(flow.openForm).toHaveBeenLastCalledWith("add-blocker")
  expect(screen.getByText("No open blockers.")).toBeTruthy()
})

test.each(["Paid", "Reconciled"])(
  "%s never offers stage reversal or an unavailable forward move",
  (stage) => {
    record.stage = stage
    record.allowed_next_stages = []
    mount("stage")
    expect(screen.queryByRole("button", { name: /Move back/ })).toBeNull()
    expect(screen.queryByText("Blockers", { selector: "h3" })).toBeNull()
  },
)

test("locked and uncertain states explain the recovery action", () => {
  flow.uncertain = true
  flow.error = "Unable to confirm write"
  const { onUnlock } = mount(undefined, true)
  fireEvent.click(screen.getByRole("button", { name: "Go to details" }))
  expect(onUnlock).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole("button", { name: "Check latest" }))
  expect(flow.readLatest).toHaveBeenCalledOnce()
  expect(
    screen.getByRole("button", { name: "New blocker" }).matches(":disabled"),
  ).toBe(true)
})

test.each(["review", "stale"] as const)(
  "%s keeps or discards a draft only on explicit choice",
  (state) => {
    Object.assign(flow, { [state]: true })
    mount()
    fireEvent.click(screen.getByRole("button", { name: "Keep my draft" }))
    expect(flow.keepDraft).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByRole("button", { name: "Discard" }))
    expect(flow.reset).toHaveBeenCalledOnce()
  },
)

test.each(["stage", "outcome", "add-blocker"] as const)(
  "%s form updates its fields, submits once, and can be cancelled",
  (action) => {
    flow.open = action
    flow.draft = { ...flow.draft, stage: "Requested" }
    flow.errors = { source: "Source is required", note: "Check the note" }
    mount()
    const updates: [string, string][] =
      action === "stage"
        ? [["Reason for moving back", "Corrected evidence"]]
        : action === "outcome"
          ? [
              ["Outcome source", "HR"],
              ["Outcome reference", "HR-123"],
              ["Outcome note", "Recorded externally"],
            ]
          : [["Blocker description", "Check supporting letter"]]
    for (const [label, value] of updates)
      fireEvent.change(screen.getByLabelText(label), { target: { value } })
    if (action === "add-blocker") {
      fireEvent.change(screen.getByLabelText("Blocker type"), {
        target: { value: "business_exception" },
      })
      expect(flow.update).toHaveBeenLastCalledWith({
        blockerKind: "business_exception",
      })
    }
    const form = screen.getByRole("form", {
      name:
        action === "stage"
          ? "Move back"
          : action === "outcome"
            ? "Record outcome"
            : "New blocker",
    })
    fireEvent.submit(form)
    expect(flow.submit).toHaveBeenCalledOnce()
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }))
    expect(flow.reset).toHaveBeenCalledOnce()
  },
)

test("ordinary blockers expose edit and resolve with their retained identity and description", () => {
  record.open_blockers = [blocker({ description: "A".repeat(60) })]
  mount("blockers")
  fireEvent.click(screen.getByRole("button", { name: /^Edit blocker:/ }))
  expect(flow.openForm).toHaveBeenLastCalledWith("edit-blocker", {
    blockerId: "5",
    description: "A".repeat(60),
  })
  fireEvent.click(screen.getByRole("button", { name: /^Resolve blocker:/ }))
  expect(flow.openForm).toHaveBeenLastCalledWith("resolve-blocker", {
    blockerId: "5",
  })
  expect(screen.queryByRole("button", { name: "Record outcome" })).toBeNull()
})

test("editing a blocker shows its field error and saving calls the workflow submit handler", () => {
  record.open_blockers = [blocker()]
  flow.open = "edit-blocker"
  flow.draft.blockerId = "5"
  flow.errors.description = "Please explain"
  mount()
  fireEvent.change(screen.getByLabelText("Blocker description"), {
    target: { value: "Updated source requirement" },
  })
  expect(flow.update).toHaveBeenLastCalledWith({
    description: "Updated source requirement",
  })
  fireEvent.submit(screen.getByRole("form", { name: "Edit blocker" }))
  expect(flow.submit).toHaveBeenCalledOnce()
})

test.each(["ordinary", "business_exception"] as const)(
  "%s resolution accepts notes and evidence while blocking save during upload",
  (kind) => {
    record.open_blockers = [blocker({ kind })]
    flow.open = "resolve-blocker"
    flow.draft.blockerId = "5"
    flow.errors.evidence = "Choose verifiable evidence"
    const view = mount()
    fireEvent.change(screen.getByLabelText("Resolution note"), {
      target: { value: "Checked original" },
    })
    expect(flow.update).toHaveBeenLastCalledWith({ note: "Checked original" })
    fireEvent.change(screen.getByLabelText("Resolution evidence reference"), {
      target: { value: "Reference 123" },
    })
    expect(flow.update).toHaveBeenLastCalledWith({ evidence: "Reference 123" })
    fireEvent.click(
      screen.getByRole("button", { name: "Select synthetic evidence" }),
    )
    expect(flow.update).toHaveBeenLastCalledWith({
      evidenceIds: ["evidence-1"],
    })
    const submit = screen.getByRole("button", {
      name:
        kind === "ordinary"
          ? "Resolve blocker"
          : "Submit for supervisor review",
    })
    fireEvent.click(screen.getByRole("button", { name: "Start upload" }))
    expect(submit.matches(":disabled")).toBe(true)
    fireEvent.click(screen.getByRole("button", { name: "Finish upload" }))
    expect(submit.matches(":disabled")).toBe(false)
    flow.draft.evidenceIds = ["evidence-1"]
    flow.errors = {}
    view.rerender(
      <WorkflowPanel
        record={record}
        flow={flow}
        locked={false}
        onUnlock={vi.fn()}
      />,
    )
    expect(
      screen
        .getByLabelText("Resolution evidence reference")
        .getAttribute("aria-required"),
    ).toBe("false")
    fireEvent.submit(screen.getByRole("form", { name: "Resolve blocker" }))
    expect(flow.submit).toHaveBeenCalledOnce()
  },
)

test.each(["pending_review", "changes_requested", "withdrawn"] as const)(
  "%s preserves the submission and reviewer feedback",
  (resolution_status) => {
    record.open_blockers = [
      blocker({
        kind: "business_exception",
        resolution_status,
        resolution_note: "Resolution explanation",
        evidence_reference:
          resolution_status === "withdrawn"
            ? "javascript:alert(1)"
            : "https://example.test/evidence",
        review_note: "Check source date",
        submitted_by_user_id: "someone",
      }),
    ]
    mount()
    expect(screen.getByText("Resolution explanation")).toBeTruthy()
    expect(screen.getByText("Check source date")).toBeTruthy()
    expect(
      screen.queryByRole("link", { name: "javascript:alert(1)" }),
    ).toBeNull()
  },
)

test("a different authorised supervisor can approve or request changes, while the submitter can only withdraw", () => {
  const identity = {
    user: { id: "reviewer" },
    capabilities: ["case_supervisor", "operations"],
  }
  vi.mocked(useOptionalAuth).mockReturnValue({
    identity,
  } as unknown as NonNullable<ReturnType<typeof useOptionalAuth>>)
  record.open_blockers = [
    blocker({
      kind: "business_exception",
      resolution_status: "pending_review",
      submitted_by_user_id: "submitter",
    }),
  ]
  const view = mount()
  fireEvent.click(screen.getByRole("button", { name: "Review resolution" }))
  expect(flow.openForm).toHaveBeenLastCalledWith("review-blocker", {
    blockerId: "5",
  })
  flow.open = "review-blocker"
  flow.draft.blockerId = "5"
  view.rerender(
    <WorkflowPanel
      record={record}
      flow={flow}
      locked={false}
      onUnlock={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText("Blocker review decision"), {
    target: { value: "request_changes" },
  })
  expect(flow.update).toHaveBeenLastCalledWith({ decision: "request_changes" })
  fireEvent.change(screen.getByLabelText("Supervisor review note"), {
    target: { value: "Check again" },
  })
  expect(flow.update).toHaveBeenLastCalledWith({ note: "Check again" })
  flow.draft.decision = "request_changes"
  view.rerender(
    <WorkflowPanel
      record={record}
      flow={flow}
      locked={false}
      onUnlock={vi.fn()}
    />,
  )
  expect(screen.getByRole("button", { name: "Request changes" })).toBeTruthy()
  identity.user.id = "submitter"
  flow.open = null
  view.rerender(
    <WorkflowPanel
      record={record}
      flow={flow}
      locked={false}
      onUnlock={vi.fn()}
    />,
  )
  expect(screen.queryByRole("button", { name: "Review resolution" })).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Withdraw request" }))
  expect(flow.openForm).toHaveBeenLastCalledWith("withdraw-blocker", {
    blockerId: "5",
  })
  flow.open = "withdraw-blocker"
  view.rerender(
    <WorkflowPanel
      record={record}
      flow={flow}
      locked={false}
      onUnlock={vi.fn()}
    />,
  )
  fireEvent.change(screen.getByLabelText("Reason for withdrawing"), {
    target: { value: "Need more evidence" },
  })
  expect(flow.update).toHaveBeenLastCalledWith({ note: "Need more evidence" })
  fireEvent.submit(
    screen.getByRole("form", { name: "Withdraw resolution request" }),
  )
  expect(flow.submit).toHaveBeenCalledOnce()
})
