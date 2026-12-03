// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import LiveReconciliation from "./LiveReconciliation.tsx"
import { useReconciliation } from "./useReconciliation.ts"
import {
  createLifecycleServices,
  createWorkflowServices,
} from "./workflowServices.ts"
import {
  getReconciliation,
  recordInvestigation,
  reviewInvestigation,
  type PaymentOption,
} from "../api/reconciliation.ts"
import { reconciliation } from "../test/fixtures.ts"
import { sampleDetails } from "./workflowFixtures.ts"
import type { InvestigationSubmission } from "./investigation.ts"
import type { ResolutionReview } from "../api/caseDetails.ts"
import type AllocationPanel from "./AllocationPanel.tsx"
import type InvestigationPanel from "./InvestigationPanel.tsx"
import type PaymentChoice from "./PaymentChoice.tsx"
const mocks = vi.hoisted(() => ({
  identity: true,
  amount: "500.00",
  draft: true,
}))
const submission: InvestigationSubmission = {
  submission_id: "sub",
  expected_version: 1,
  run_id: "run",
  run_version: 1,
  status: "investigating",
  note: "Check evidence",
  finance_contact: "",
  evidence_reference: "Retained file",
}
const decision: ResolutionReview = {
  expected_version: 1,
  submission_id: "review",
  decision: "approve",
  note: "Reviewed",
  note_format: "plain",
}
vi.mock("./useReconciliation.ts", () => ({ useReconciliation: vi.fn() }))
vi.mock("./workflowServices.ts", () => ({
  createLifecycleServices: vi.fn(),
  createWorkflowServices: vi.fn(),
}))
vi.mock("../api/reconciliation.ts", () => ({
  getReconciliation: vi.fn(),
  recordInvestigation: vi.fn(),
  reviewInvestigation: vi.fn(),
}))
vi.mock("../auth/AuthContext.tsx", () => ({
  useOptionalAuth: () =>
    mocks.identity
      ? { identity: { user: { id: "actor" }, operations_team_id: "team" } }
      : null,
}))
vi.mock("./ReconciliationPanel.tsx", () => ({
  default: () => <p>Saved comparison</p>,
}))
vi.mock("./FieldComparisonPanel.tsx", () => ({
  default: () => <p>Field comparison</p>,
  fallbackComparison: vi.fn(),
}))
vi.mock("./EvidencedCompletionPanel.tsx", () => ({
  default: () => <p>Completion controls</p>,
}))
vi.mock("./PaymentChoice.tsx", () => ({
  default: (props: Parameters<typeof PaymentChoice>[0]) => (
    <>
      <p>Source {props.selected?.payment_id ?? "none"}</p>
      <button onClick={() => props.onSelect("second")}>
        Select second source
      </button>
      <button onClick={props.onFollowUp}>Source follow-up</button>
    </>
  ),
}))
vi.mock("./AllocationPanel.tsx", () => ({
  default: (props: Parameters<typeof AllocationPanel>[0]) => (
    <>
      <p>Suggested {props.suggestedAmount ?? "none"}</p>
      <button onClick={() => props.onDirtyChange?.(true)}>
        Dirty allocation
      </button>
      <button
        onClick={() =>
          props.onCaseAmountChange?.({
            amount: mocks.amount,
            draft: mocks.draft,
          })
        }
      >
        Amount changed
      </button>
      <button onClick={props.onChanged}>Allocation saved</button>
    </>
  ),
}))
vi.mock("./InvestigationPanel.tsx", () => ({
  default: (props: Parameters<typeof InvestigationPanel>[0]) => (
    <>
      <p>History only {String(props.historyOnly)}</p>
      <button onClick={() => void props.onSave(submission)}>
        Save investigation
      </button>
      <button onClick={() => void props.onReview?.("entry", decision)}>
        Review investigation
      </button>
      <button onClick={() => void props.onReload()}>
        Reload investigation
      </button>
    </>
  ),
}))
const routes = {
  version: "phase3-v1" as const,
  workspace: "/api/w",
  save_draft: "/api/d",
  preview: "/api/p",
  confirm: "/api/c",
  review: "/api/r",
  operations: "/api/o",
}
const option = (id: string): PaymentOption => ({
  payment_id: id,
  label: id,
  relation: "identifier",
  reliable: true,
  usable: true,
  amount_basis: "above_ea_supplement",
  available: { amount: "390.00", currency: "AUD" },
  amount: { amount: "400.00", currency: "AUD" },
  workflow: routes,
})
let data: ReturnType<typeof reconciliation>
let refresh = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  window.history.replaceState(null, "", "/")
  mocks.identity = true
  mocks.amount = "500.00"
  mocks.draft = true
  data = {
    ...reconciliation(),
    detail_comparison: {
      ...sampleDetails(),
      case_id: 12,
      expected_amount: { amount: "400.00", currency: "AUD" },
    },
    workflow_options: [option("first"), option("second")],
  }
  refresh = vi.fn()
  vi.mocked(useReconciliation).mockImplementation(() => ({
    data,
    state: { kind: "ready", snapshot: data.snapshot! },
    pending: false,
    scope: "actor:team",
    refresh,
  }))
  vi.mocked(createWorkflowServices).mockReturnValue(
    {} as ReturnType<typeof createWorkflowServices>,
  )
  vi.mocked(createLifecycleServices).mockReturnValue({ operation: vi.fn() })
  vi.mocked(recordInvestigation).mockResolvedValue(data.investigation)
  vi.mocked(reviewInvestigation).mockResolvedValue(data.investigation)
  vi.mocked(getReconciliation).mockResolvedValue(data)
})
afterEach(cleanup)

test("guided evidence actions refresh both the page and comparison and navigate deliberately", () => {
  const onChanged = vi.fn(),
    onTaskChange = vi.fn()
  render(
    <LiveReconciliation
      caseId={12}
      revision={1}
      guidedTask="evidence"
      onChanged={onChanged}
      onTaskChange={onTaskChange}
    />,
  )
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh payment checks" }),
  )
  expect(refresh).toHaveBeenCalledOnce()
  expect(onChanged).toHaveBeenCalledOnce()
  fireEvent.click(
    screen.getByRole("button", { name: "Review source allocation" }),
  )
  expect(onTaskChange).toHaveBeenCalledWith("allocate")
})

test("source follow-up uses the guided navigation callback", () => {
  const onTaskChange = vi.fn()
  render(
    <LiveReconciliation
      caseId={12}
      revision={1}
      guidedTask="allocate"
      onTaskChange={onTaskChange}
    />,
  )
  fireEvent.click(screen.getByRole("button", { name: "Source follow-up" }))
  expect(onTaskChange).toHaveBeenCalledWith("followup")
})

test("investigation and review callbacks preserve the case, payload and reload the saved state", async () => {
  const onChanged = vi.fn()
  render(
    <LiveReconciliation
      caseId={12}
      revision={1}
      guidedTask="followup"
      onChanged={onChanged}
    />,
  )
  fireEvent.click(screen.getByRole("button", { name: "Save investigation" }))
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
  expect(recordInvestigation).toHaveBeenCalledExactlyOnceWith(12, submission)
  fireEvent.click(screen.getByRole("button", { name: "Review investigation" }))
  await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2))
  expect(reviewInvestigation).toHaveBeenCalledExactlyOnceWith(
    12,
    "entry",
    decision,
  )
  fireEvent.click(screen.getByRole("button", { name: "Reload investigation" }))
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(3))
  expect(getReconciliation).toHaveBeenCalledExactlyOnceWith(12)
})

test.each([false, true])(
  "switching source with unsaved work discards only after confirmation %s",
  (discard) => {
    window.history.replaceState(null, "", "/?payment_source=first")
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(discard),
      dirty = vi.fn()
    render(
      <LiveReconciliation
        caseId={12}
        revision={1}
        guidedTask="allocate"
        onDraftDirtyChange={dirty}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Dirty allocation" }))
    fireEvent.click(
      screen.getByRole("button", { name: "Select second source" }),
    )
    expect(confirm).toHaveBeenCalledOnce()
    expect(
      screen.getByText(`Source ${discard ? "second" : "first"}`),
    ).toBeTruthy()
    expect(dirty).toHaveBeenLastCalledWith(!discard)
  },
)

test.each(["valid", "invalid", "currency-mismatch", "saved"])(
  "draft amount presentation %s cannot alter saved evidence",
  (mode) => {
    window.history.replaceState(null, "", "/?payment_source=first")
    if (mode === "invalid") mocks.amount = "bad"
    if (mode === "saved") mocks.draft = false
    if (mode === "currency-mismatch")
      data.workflow_options![0].amount = { amount: "400.00", currency: "USD" }
    render(
      <LiveReconciliation caseId={12} revision={1} guidedTask="allocate" />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Amount changed" }))
    expect(!!screen.queryByText("For this Case · draft")).toBe(
      mode === "valid" || mode === "currency-mismatch",
    )
    if (mode === "currency-mismatch")
      expect(screen.getByText("Not comparable")).toBeTruthy()
    if (mode === "valid") expect(screen.getByText("+$100.00")).toBeTruthy()
    expect(data.snapshot!.actual.amount!.amount).toBe("390.00")
  },
)

test.each(["no-identity", "bad-workflow"])(
  "unavailable %s cannot mount allocation controls",
  (mode) => {
    window.history.replaceState(null, "", "/?payment_source=first")
    if (mode === "no-identity") mocks.identity = false
    else
      vi.mocked(createWorkflowServices).mockImplementation(() => {
        throw new Error("Invalid advertisement")
      })
    render(
      <LiveReconciliation caseId={12} revision={1} guidedTask="allocate" />,
    )
    expect(
      screen.queryByRole("button", { name: "Dirty allocation" }),
    ).toBeNull()
  },
)
