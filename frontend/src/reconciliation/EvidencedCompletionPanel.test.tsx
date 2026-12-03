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
import EvidencedCompletionPanel from "./EvidencedCompletionPanel.tsx"
import GroupImpact from "./GroupImpact.tsx"
import ProposalReviewPanel from "./ProposalReviewPanel.tsx"
import { samplePreview, sampleProposal } from "./workflowFixtures.ts"
import { deferred } from "../test/fixtures.ts"
import type {
  LifecycleActions,
  LifecycleServices,
  OperationResult,
  Proposal,
} from "./workflow.ts"
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
  }: {
    label: string
    value: string
    onChange: (text: string) => void
  }) => (
    <label>
      {label}
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  ),
}))
const toast = vi.hoisted(() => vi.fn())
vi.mock("../ui/Toast.tsx", () => ({ useToast: () => toast }))
beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})
afterEach(cleanup)
const eligibility = (): LifecycleActions => ({
  case_id: 12,
  case_version: 3,
  record_paid: {
    allowed: true,
    explanation: "Final payment supported",
    evidence: [
      { id: "e1", label: "Payroll receipt" },
      { id: "e2", label: "Final statement" },
    ],
  },
  complete: {
    allowed: true,
    explanation: "Reconciliation supported",
    evidence: [],
  },
  reopen: {
    allowed: true,
    can_invalidate_payment: true,
    explanation: "New evidence may change the result",
    evidence: [],
  },
})
function api(): LifecycleServices {
  const saved = async ({
    operation_id,
  }: {
    operation_id: string
  }): Promise<OperationResult> => ({
    id: operation_id,
    state: "succeeded",
    message: "Saved",
  })
  return {
    lifecycle: vi.fn().mockResolvedValue(eligibility()),
    operation: vi.fn(),
    recordPaid: vi.fn(saved),
    complete: vi.fn(saved),
    reopen: vi.fn(saved),
  }
}

test.each([false, true])(
  "reopening records a trimmed reason and explicit invalidation choice (%s)",
  async (invalidate) => {
    const services = api(),
      onChanged = vi.fn()
    render(
      <EvidencedCompletionPanel
        caseId={12}
        caseVersion={3}
        services={services}
        scope="actor:team"
        onChanged={onChanged}
      />,
    )
    await screen.findByText("Final payment supported")
    fireEvent.submit(
      screen.getByLabelText("Reason for reopening").closest("form")!,
    )
    expect(services.reopen).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText("Reason for reopening"), {
      target: { value: "  New bank evidence  " },
    })
    if (invalidate)
      await userEvent.click(
        screen.getByRole("checkbox", {
          name: /evidence no longer establishes final payment/,
        }),
      )
    await userEvent.click(
      screen.getByRole("button", {
        name: "Reopen reconciliation with a reason",
      }),
    )
    expect(services.reopen).toHaveBeenCalledWith({
      operation_id: expect.any(String),
      expected_version: 3,
      reason: "New bank evidence",
      payment_invalidated: invalidate,
    })
    await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
    expect(toast).not.toHaveBeenCalled()
  },
)

test("deselecting evidence removes it from the final payment receipt", async () => {
  const services = api()
  render(
    <EvidencedCompletionPanel
      caseId={12}
      caseVersion={3}
      services={services}
      scope="actor:team"
    />,
  )
  await userEvent.click(
    await screen.findByRole("checkbox", { name: "Payroll receipt" }),
  )
  await userEvent.click(
    screen.getByRole("checkbox", { name: "Final statement" }),
  )
  await userEvent.click(
    screen.getByRole("checkbox", { name: "Payroll receipt" }),
  )
  fireEvent.change(screen.getByLabelText("Completion evidence / reason"), {
    target: { value: "  Final statement verified  " },
  })
  await userEvent.click(screen.getByRole("button", { name: "Record payment" }))
  expect(services.recordPaid).toHaveBeenCalledWith({
    operation_id: expect.any(String),
    expected_version: 3,
    evidence_ids: ["e2"],
    action_code: "record_final_payment",
    reason: "Final statement verified",
  })
})

test.each([false, true])(
  "late eligibility cannot update an unmounted panel (reject=%s)",
  async (reject) => {
    const services = api(),
      pending = deferred<LifecycleActions>()
    vi.mocked(services.lifecycle!).mockReturnValue(pending.promise)
    const view = render(
      <EvidencedCompletionPanel
        caseId={12}
        caseVersion={3}
        services={services}
        scope="actor:team"
      />,
    )
    const signal = vi.mocked(services.lifecycle!).mock.calls[0][0]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (reject) pending.reject("Unknown")
      else pending.resolve(eligibility())
    })
    expect(screen.queryByRole("alert")).toBeNull()
  },
)

test.each(["wrong-case", "wrong-version", "unknown-error"])(
  "invalid eligibility %s blocks every write",
  async (mode) => {
    const services = api()
    if (mode === "unknown-error")
      vi.mocked(services.lifecycle!).mockRejectedValue(null)
    else
      vi.mocked(services.lifecycle!).mockResolvedValue({
        ...eligibility(),
        ...(mode === "wrong-case" ? { case_id: 13 } : { case_version: 2 }),
      })
    render(
      <EvidencedCompletionPanel
        caseId={12}
        caseVersion={3}
        services={services}
        scope="actor:team"
      />,
    )
    expect((await screen.findByRole("alert")).textContent).toBe(
      mode === "unknown-error"
        ? "Eligibility unavailable."
        : "Completion eligibility is out of date. Reload the Case.",
    )
    expect(screen.queryByRole("button", { name: "Record payment" })).toBeNull()
  },
)

test.each(["Paid", "Payroll Processing"])(
  "guided %s exposes only its appropriate completion step",
  async (stage) => {
    const services = api()
    render(
      <EvidencedCompletionPanel
        caseId={12}
        caseVersion={3}
        services={services}
        scope="actor:team"
        guided
        caseStage={stage}
      />,
    )
    await screen.findByLabelText("Completion evidence / reason")
    expect(!!screen.queryByRole("button", { name: "Record payment" })).toBe(
      stage !== "Paid",
    )
    expect(!!screen.queryByRole("button", { name: "Mark as reconciled" })).toBe(
      stage === "Paid",
    )
  },
)

test.each([
  "applied",
  "returned",
  "rejected",
  "preserved",
  "withdrawn",
] as Proposal["state"][])(
  "recorded %s group retains fixed issues, amounts and archived history",
  (state) => {
    const preview = samplePreview()
    preview.issues = ["Recorded issue"]
    preview.cases[0].archived = true
    render(<GroupImpact value={preview} proposalState={state} />)
    expect(
      screen.getByText("Issues recorded with this fixed version:"),
    ).toBeTruthy()
    expect(screen.getByText("Recorded issue")).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
    expect(screen.getByText("Archived in the fixed preview.")).toBeTruthy()
    expect(
      screen.getByText("Original impact reason: Explicit attribution A"),
    ).toBeTruthy()
  },
)

test("current group issues are actionable and an empty group does not claim a comparison", () => {
  const preview = {
    ...samplePreview(),
    cases: [],
    issues: ["No valid lines"],
    remaining: { amount: "0.00", currency: "AUD" },
  }
  render(<GroupImpact value={preview} />)
  expect(screen.getByRole("alert").textContent).toBe("No valid lines")
  expect(
    screen.getByText("Difference — comparison is not established."),
  ).toBeTruthy()
})

test("independent approval rejects an archived affected Case and preserves the review reason", async () => {
  const proposal = sampleProposal()
  proposal.preview.cases[0].archived = true
  const onReview = vi.fn()
  render(
    <ProposalReviewPanel
      proposal={proposal}
      actorId="independent-reviewer"
      locked={false}
      onReview={onReview}
    />,
  )
  fireEvent.change(screen.getByLabelText("Decision"), {
    target: { value: "approve" },
  })
  fireEvent.change(screen.getByLabelText("Decision reason"), {
    target: { value: "Reviewed all cases" },
  })
  await userEvent.click(screen.getByRole("checkbox"))
  fireEvent.submit(screen.getByRole("form"))
  expect(
    screen.getByText(
      "A qualified independent reviewer and restored affected Cases are required.",
    ),
  ).toBeTruthy()
  expect(onReview).not.toHaveBeenCalled()
  expect(screen.getByLabelText("Decision reason")).toHaveProperty(
    "value",
    "Reviewed all cases",
  )
})

test("explicit reconciliation completion records the current version and announces success after its receipt", async () => {
  const services = api(),
    onChanged = vi.fn()
  render(
    <EvidencedCompletionPanel
      caseId={12}
      caseVersion={3}
      services={services}
      scope="actor:team"
      onChanged={onChanged}
      guided
      caseStage="Paid"
    />,
  )
  await screen.findByRole("button", { name: "Mark as reconciled" })
  fireEvent.change(screen.getByLabelText("Completion evidence / reason"), {
    target: { value: "  Full source reviewed  " },
  })
  await userEvent.click(
    screen.getByRole("button", { name: "Mark as reconciled" }),
  )
  expect(services.complete).toHaveBeenCalledWith({
    operation_id: expect.any(String),
    expected_version: 3,
    action_code: "complete_reconciliation",
    reason: "Full source reviewed",
  })
  await waitFor(() => expect(onChanged).toHaveBeenCalledOnce())
  expect(toast).toHaveBeenCalledExactlyOnceWith({
    variant: "reconciled",
    message: "Case #12 is complete. All reconciliation checks are saved.",
  })
})

test.each([
  "approve",
  "return_changes",
  "reject",
  "preserve_original",
  "withdraw",
] as const)(
  "proposal %s sends the explicit outcome with fixed version and trimmed reason",
  async (decision) => {
    const proposal = sampleProposal()
    proposal.permissions.withdraw = true
    const onReview = vi.fn()
    render(
      <ProposalReviewPanel
        proposal={proposal}
        actorId="independent-reviewer"
        locked={false}
        onReview={onReview}
      />,
    )
    fireEvent.change(screen.getByLabelText("Decision"), {
      target: { value: decision },
    })
    fireEvent.change(screen.getByLabelText("Decision reason"), {
      target: { value: "  Reviewed fixed group  " },
    })
    await userEvent.click(screen.getByRole("checkbox"))
    await userEvent.click(
      screen.getByRole("button", { name: "Record explicit review outcome" }),
    )
    expect(onReview).toHaveBeenCalledExactlyOnceWith({
      operation_id: "",
      proposal_id: proposal.id,
      expected_version: 1,
      decision,
      reason: "Reviewed fixed group",
    })
  },
)
