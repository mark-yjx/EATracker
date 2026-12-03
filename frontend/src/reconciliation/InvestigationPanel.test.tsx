// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import InvestigationPanel from "./InvestigationPanel.tsx"
import type {
  InvestigationEntry,
  InvestigationRecord,
  InvestigationSubmission,
} from "./investigation.ts"
import type { ResolutionReview } from "../api/caseDetails.ts"
import { ApiError, NetworkError } from "../api/http.ts"
import { deferred } from "../test/fixtures.ts"

vi.mock("../ui/RichNote.tsx", async (original) => ({
  ...(await original<typeof import("../ui/RichNote.tsx")>()),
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
    disabled?: boolean
    error?: string
  }) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        value={value}
        disabled={disabled}
        aria-invalid={!!error}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span>{error}</span>}
    </label>
  ),
}))
vi.mock("../ui/EvidencePicker.tsx", () => ({
  default: ({
    onChange,
    onBusyChange,
  }: {
    onChange: (ids: string[]) => void
    onBusyChange: (value: boolean) => void
  }) => (
    <div>
      <button type="button" onClick={() => onChange(["evidence-1"])}>
        Attach synthetic evidence
      </button>
      <button type="button" onClick={() => onBusyChange(true)}>
        Start synthetic upload
      </button>
      <button type="button" onClick={() => onBusyChange(false)}>
        Finish synthetic upload
      </button>
    </div>
  ),
  EvidenceList: ({ ids }: { ids: string[] }) => (
    <p>Evidence: {ids.join(", ")}</p>
  ),
}))
const entry = (
  patch: Partial<InvestigationEntry> = {},
): InvestigationEntry => ({
  id: "entry-1",
  submission_id: "submission-1",
  status: "pending_review",
  note: "Checked original evidence",
  note_format: "markdown",
  finance_contact: "Payroll team",
  evidence_reference: "https://example.test/evidence",
  evidence_ids: ["evidence-1"],
  run_id: "run-1",
  run_version: 1,
  actor_user_id: "requester",
  actor_name: "Requester",
  recorded_at: "2026-11-14T01:00:00Z",
  review_of_id: null,
  ...patch,
})
const empty: InvestigationRecord = { version: 0, entries: [] }
const pending: InvestigationRecord = { version: 1, entries: [entry()] }
const onSave =
  vi.fn<(submission: InvestigationSubmission) => Promise<InvestigationRecord>>()
const onReview =
  vi.fn<(
    id: string,
    submission: ResolutionReview,
  ) => Promise<InvestigationRecord>>()
const onReload = vi.fn<() => Promise<InvestigationRecord>>()
const props = () => ({
  initial: empty,
  run: { id: "run-1", version: 1 },
  canRecord: true,
  onSave,
  onReview,
  onReload,
})
beforeEach(() => {
  vi.resetAllMocks()
  onSave.mockImplementation(async (submission) => ({
    version: 1,
    entries: [entry({ ...submission, actor_user_id: "ops" })],
  }))
  onReview.mockImplementation(async (_id, submission) => ({
    version: 2,
    entries: [
      entry(),
      entry({
        id: "review-1",
        submission_id: submission.submission_id,
        status:
          submission.decision === "approve"
            ? "accepted_difference"
            : "changes_requested",
        review_of_id: "entry-1",
        actor_user_id: "reviewer",
        note: submission.note,
      }),
    ],
  }))
  onReload.mockResolvedValue(empty)
})
afterEach(cleanup)
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
function fill() {
  change("Investigation note", "  Checked all evidence  ")
  change("Evidence reference", "  Correspondence 42  ")
}
const save = () =>
  fireEvent.submit(screen.getByRole("form", { name: "Record investigation" }))
const review = () =>
  fireEvent.submit(
    screen.getByRole("form", { name: "Supervisor difference review" }),
  )
function reviewer(extra = {}) {
  return render(
    <InvestigationPanel
      {...props()}
      initial={pending}
      canReviewDifference
      currentUserId="reviewer"
      {...extra}
    />,
  )
}

test("invalid follow-up requires a note, evidence and finance contact before recording", async () => {
  render(<InvestigationPanel {...props()} />)
  change("Follow-up status", "awaiting_finance")
  save()
  expect(
    screen.getByText("Record what you checked and what needs to happen next."),
  ).toBeTruthy()
  expect(
    screen.getByText(
      "Add a source row, correspondence reference or other evidence.",
    ),
  ).toBeTruthy()
  expect(
    screen.getByText(
      "Name the finance contact or team responsible for the follow-up.",
    ),
  ).toBeTruthy()
  expect(onSave).not.toHaveBeenCalled()
  fill()
  change("Finance contact or team", "  Payroll  ")
  save()
  await screen.findByText(
    "Investigation recorded. The payment difference and case stage are unchanged.",
  )
  expect(onSave).toHaveBeenCalledWith(
    expect.objectContaining({
      note: "Checked all evidence",
      finance_contact: "Payroll",
      evidence_reference: "Correspondence 42",
      expected_version: 0,
      run_id: "run-1",
      run_version: 1,
    }),
  )
  expect(screen.getByLabelText("Investigation note")).toHaveProperty(
    "value",
    "",
  )
})
test("attached evidence satisfies provenance, and pending uploads prevent premature submission", async () => {
  render(
    <InvestigationPanel {...props()} caseId={12} compact canAcceptDifference />,
  )
  change("Investigation note", "Evidence checked")
  change("Follow-up status", "pending_review")
  expect(
    screen.getByText(
      "The difference stays open until another Supervisor approves.",
    ),
  ).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", { name: "Attach synthetic evidence" }),
  )
  fireEvent.click(
    screen.getByRole("button", { name: "Start synthetic upload" }),
  )
  save()
  expect(onSave).not.toHaveBeenCalled()
  fireEvent.click(
    screen.getByRole("button", { name: "Finish synthetic upload" }),
  )
  save()
  await waitFor(() => expect(onSave).toHaveBeenCalledOnce())
  expect(onSave).toHaveBeenCalledWith(
    expect.objectContaining({
      evidence_ids: ["evidence-1"],
      evidence_reference: "",
      status: "pending_review",
    }),
  )
})
test("withdrawn resolution permission is rechecked even when the draft already selected review", async () => {
  const view = render(<InvestigationPanel {...props()} canAcceptDifference />)
  change("Follow-up status", "pending_review")
  fill()
  view.rerender(<InvestigationPanel {...props()} canAcceptDifference={false} />)
  save()
  expect(screen.getByRole("alert").textContent).toContain(
    "current complete comparison",
  )
  expect(onSave).not.toHaveBeenCalled()
})
test.each([
  [403, "Your access changed."],
  [409, "The investigation changed"],
  [500, "The save outcome is not confirmed."],
] as const)(
  "save HTTP %s retains a draft and prevents an unsafe second write",
  async (status, message) => {
    onSave.mockRejectedValue(
      new ApiError(status, "SYNTHETIC", "Rejected", {}, undefined, {}),
    )
    render(<InvestigationPanel {...props()} />)
    fill()
    save()
    await screen.findByText(new RegExp(message))
    expect(screen.getByLabelText("Investigation note")).toHaveProperty(
      "value",
      "  Checked all evidence  ",
    )
    save()
    expect(onSave).toHaveBeenCalledOnce()
  },
)
test.each([new Error("Validation rejected"), null])(
  "definite save error preserves editable draft and its original submission identity",
  async (cause) => {
    onSave.mockRejectedValueOnce(cause)
    render(<InvestigationPanel {...props()} />)
    fill()
    save()
    await screen.findByText(
      cause instanceof Error
        ? cause.message
        : "The investigation could not be recorded.",
    )
    save()
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))
    expect(onSave.mock.calls[1][0].submission_id).toBe(
      onSave.mock.calls[0][0].submission_id,
    )
  },
)
test("unconfirmed returned history is checked by reading the original submission before another write", async () => {
  onSave.mockResolvedValue(empty)
  render(<InvestigationPanel {...props()} />)
  fill()
  save()
  await screen.findByText(/save outcome is not confirmed/)
  const submission = onSave.mock.calls[0][0]
  onReload.mockResolvedValue({ version: 1, entries: [entry(submission)] })
  fireEvent.click(
    screen.getByRole("button", { name: "Check latest investigation" }),
  )
  await screen.findByText(/Investigation recorded/)
  expect(onSave).toHaveBeenCalledOnce()
  expect(screen.getByLabelText("Investigation note")).toHaveProperty(
    "value",
    "",
  )
})
test("reload failure retains the freeze and a later unmatched history needs explicit review", async () => {
  onSave.mockRejectedValue(new NetworkError())
  onReload
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({
      version: 2,
      entries: [entry({ status: "investigating" })],
    })
  render(<InvestigationPanel {...props()} />)
  fill()
  save()
  fireEvent.click(
    await screen.findByRole("button", { name: "Check latest investigation" }),
  )
  await screen.findByText(/latest history could not be loaded/)
  expect(
    screen
      .getByRole("button", { name: "Record investigation" })
      .matches(":disabled"),
  ).toBe(true)
  fireEvent.click(
    screen.getByRole("button", { name: "Check latest investigation" }),
  )
  fireEvent.click(
    await screen.findByRole("button", {
      name: "I have reviewed the latest history",
    }),
  )
  expect(
    screen
      .getByRole("button", { name: "Record investigation" })
      .matches(":disabled"),
  ).toBe(false)
})
test("comparison changing during save keeps the draft until the new comparison is reviewed", async () => {
  const response = deferred<InvestigationRecord>()
  onSave.mockReturnValue(response.promise)
  const view = render(<InvestigationPanel {...props()} />)
  fill()
  save()
  save()
  expect(onSave).toHaveBeenCalledOnce()
  view.rerender(
    <InvestigationPanel {...props()} run={{ id: "run-2", version: 2 }} />,
  )
  await act(async () =>
    response.resolve({ version: 1, entries: [entry(onSave.mock.calls[0][0])] }),
  )
  expect(screen.getByText(/comparison changed during recording/)).toBeTruthy()
  expect(screen.getByLabelText("Investigation note")).toHaveProperty(
    "value",
    "  Checked all evidence  ",
  )
})
test("new history arriving while editing is shown without replacing the draft", () => {
  const view = render(<InvestigationPanel {...props()} />)
  fill()
  view.rerender(
    <InvestigationPanel
      {...props()}
      initial={{ version: 1, entries: [entry({ status: "investigating" })] }}
    />,
  )
  expect(
    screen.getByText(/New investigation history is available/),
  ).toBeTruthy()
  expect(screen.getByLabelText("Investigation note")).toHaveProperty(
    "value",
    "  Checked all evidence  ",
  )
  expect(
    screen.getByRole("button", { name: "I have reviewed the latest history" }),
  ).toBeTruthy()
})
test("history arriving for the pending save settles the exact submission", async () => {
  const response = deferred<InvestigationRecord>()
  onSave.mockReturnValue(response.promise)
  const view = render(<InvestigationPanel {...props()} />)
  fill()
  save()
  const next = { version: 1, entries: [entry(onSave.mock.calls[0][0])] }
  view.rerender(<InvestigationPanel {...props()} initial={next} />)
  expect(screen.getByText(/Investigation recorded/)).toBeTruthy()
  expect(screen.getByLabelText("Investigation note")).toHaveProperty(
    "value",
    "",
  )
  await act(async () => response.resolve(next))
})
test.each(["approve", "request_changes"] as const)(
  "independent supervisor can %s with a versioned note",
  async (decision) => {
    reviewer({ caseId: 12, compact: true })
    review()
    expect(
      screen.getByText("Add a review note within 2,000 characters."),
    ).toBeTruthy()
    change("Supervisor review note", "  Checked comparison and evidence  ")
    change("Difference review decision", decision)
    review()
    await screen.findByText(
      decision === "approve"
        ? "Difference approved. The original amounts, difference and Case stage are retained."
        : "Changes requested. The difference still needs attention.",
    )
    expect(onReview).toHaveBeenCalledWith(
      "entry-1",
      expect.objectContaining({
        expected_version: 1,
        submission_id: expect.any(String),
        decision,
        note: "Checked comparison and evidence",
        note_format: "markdown",
      }),
    )
    expect(onSave).not.toHaveBeenCalled()
  },
)
test("overlong review note is rejected before calling the supervisor command", () => {
  reviewer()
  change("Supervisor review note", "x".repeat(2001))
  review()
  expect(
    screen.getByText("Add a review note within 2,000 characters."),
  ).toBeTruthy()
  expect(onReview).not.toHaveBeenCalled()
})
test("permission rejection freezes supervisor review but retains its note", async () => {
  onReview.mockRejectedValue(
    new ApiError(403, "FORBIDDEN", "Denied", {}, undefined, {}),
  )
  reviewer()
  change("Supervisor review note", "Reviewed source")
  review()
  await screen.findByText(
    "Your access changed. The review was not recorded. Your note is retained.",
  )
  review()
  expect(onReview).toHaveBeenCalledOnce()
  expect(screen.getByLabelText("Supervisor review note")).toHaveProperty(
    "value",
    "Reviewed source",
  )
})
test.each(["network", "missing-entry", "changed-run"])(
  "uncertain supervisor %s checks history before another review",
  async (mode) => {
    const response = deferred<InvestigationRecord>()
    onReview.mockReturnValue(response.promise)
    const view = reviewer()
    change("Supervisor review note", "Reviewed source")
    review()
    review()
    expect(onReview).toHaveBeenCalledOnce()
    if (mode === "changed-run")
      view.rerender(
        <InvestigationPanel
          {...props()}
          initial={pending}
          canReviewDifference
          currentUserId="reviewer"
          run={{ id: "run-2", version: 2 }}
        />,
      )
    await act(async () =>
      mode === "network"
        ? response.reject(new NetworkError())
        : response.resolve(
            mode === "missing-entry"
              ? pending
              : {
                  version: 2,
                  entries: [
                    entry({
                      submission_id: onReview.mock.calls[0][1].submission_id,
                      status: "accepted_difference",
                    }),
                  ],
                },
          ),
    )
    expect(
      screen.getByText(/Check the latest comparison and investigation/),
    ).toBeTruthy()
    expect(screen.getByLabelText("Supervisor review note")).toHaveProperty(
      "value",
      "Reviewed source",
    )
    onReload.mockResolvedValue({
      version: 2,
      entries: [
        entry({
          submission_id: onReview.mock.calls[0][1].submission_id,
          status: "accepted_difference",
          review_of_id: "entry-1",
        }),
      ],
    })
    fireEvent.click(
      screen.getByRole("button", { name: "Check latest investigation" }),
    )
    await screen.findByText(/Investigation recorded/)
    expect(onReview).toHaveBeenCalledOnce()
  },
)
test("history updates can confirm a pending supervisor review by its submission identity", async () => {
  const response = deferred<InvestigationRecord>()
  onReview.mockReturnValue(response.promise)
  const view = reviewer()
  change("Supervisor review note", "Reviewed source")
  review()
  const next: InvestigationRecord = {
    version: 2,
    entries: [
      entry({
        status: "accepted_difference",
        submission_id: onReview.mock.calls[0][1].submission_id,
        review_of_id: "entry-1",
      }),
    ],
  }
  view.rerender(
    <InvestigationPanel
      {...props()}
      initial={next}
      canReviewDifference
      currentUserId="reviewer"
    />,
  )
  expect(screen.getByText(/Investigation recorded/)).toBeTruthy()
  await act(async () => response.resolve(next))
})
test("historical and read-only records display retained evidence without offering write forms", () => {
  const initial: InvestigationRecord = {
    version: 3,
    entries: [
      entry({
        status: "accepted_difference",
        evidence_reference: "javascript:alert(1)",
        review_of_id: null,
        run_id: "old",
      }),
      entry({
        id: "changes",
        status: "changes_requested",
        finance_contact: "",
        evidence_reference: "Email 12",
      }),
      entry({ id: "note", status: "awaiting_payment" }),
    ],
  }
  render(
    <InvestigationPanel
      {...props()}
      initial={initial}
      canRecord={false}
      historyOnly
    />,
  )
  expect(screen.queryByRole("form")).toBeNull()
  expect(
    screen.getByText(/Recording requires current Operations permission/),
  ).toBeTruthy()
  expect(screen.queryByRole("link", { name: "javascript:alert(1)" })).toBeNull()
  expect(screen.getByText("javascript:alert(1)")).toBeTruthy()
  expect(screen.getByText(/earlier review, no current acceptance/)).toBeTruthy()
})
