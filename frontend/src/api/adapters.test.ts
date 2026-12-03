import * as evidence from "./evidence.ts"
import { loadPaymentSources } from "./paymentSources.ts"
import { reviewInvestigation } from "./reconciliation.ts"
import { previewPaymentEmail } from "./paymentIntake.ts"
import * as details from "./caseDetails.ts"
import * as email from "./emailIntake.ts"
import * as rules from "./supervisorRules.ts"
import * as batches from "./paymentBatch.ts"
import { beforeEach, expect, test, vi } from "vitest"
import { ApiError, request, requestBlob } from "./http.ts"
import * as payroll from "./payroll.ts"
import { getTeamInsights } from "./insights.ts"
import { loadList } from "./workspaceList.ts"
import { emptyView } from "../cases/workspaceList.ts"
import {
  inspectComparisonFile,
  compareFiles,
  type FileComparisonInput,
} from "./fileComparison.ts"
import {
  inspectPaymentFile,
  previewPaymentFile,
  getPaymentPreview,
  confirmPayments,
  toBase64,
  type SourceContext,
} from "./paymentIntake.ts"
import { policyServices } from "../policies/api.ts"
import {
  createLifecycleServices,
  createPaymentWorkflowServices,
  createWorkflowServices,
} from "../reconciliation/workflowServices.ts"
import { createPhase2Services } from "../phase2/services.ts"
import { caseRecord } from "../test/fixtures.ts"
import type { Identity } from "./auth.ts"

vi.mock("./http.ts", async (original) => ({
  ...(await original<typeof import("./http.ts")>()),
  request: vi.fn(),
  requestBlob: vi.fn(),
}))
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(request).mockResolvedValue({})
})
const signal = new AbortController().signal
const context: SourceContext = {
  source_name: "Synthetic ledger",
  source_context: "November",
  source_kind: "synthetic",
  amount_basis: "unknown",
  currency: null,
  period_start: null,
  period_end: null,
  cutoff_at: null,
  coverage_status: "unknown",
}
const identity: Identity = {
  user: {
    id: "operator",
    username: "synthetic",
    display_name: "Synthetic",
    active: true,
  },
  operations_team_id: "team",
  capabilities: ["operations", "account_admin", "case_supervisor"],
}

test.each([
  null,
  {},
  { version: 1.5, warning_days: 1 },
  { version: 1, warning_days: 1.5 },
])(
  "incomplete payroll configuration %j is rejected before editing",
  async (response) => {
    vi.mocked(request).mockResolvedValue(response)
    await expect(payroll.getPayrollSettings(signal)).rejects.toThrow(
      "Payroll settings are incomplete",
    )
  },
)
test.each([null, {}, "bad"])(
  "non-list calendar response %j is rejected",
  async (response) => {
    vi.mocked(request).mockResolvedValue(response)
    await expect(payroll.getPayrollCycles(signal)).rejects.toThrow(
      "Payroll cycles are incomplete",
    )
  },
)
test.each([
  null,
  { case_id: 99 },
  { case_id: 12, settings: null, reasons: [] },
  { case_id: 12, settings: {}, reasons: null },
])(
  "case payroll response must belong to this case and contain settings and reasons",
  async (response) => {
    vi.mocked(request).mockResolvedValue(response)
    await expect(payroll.getCasePayroll(12, signal)).rejects.toThrow(
      "Payroll information for this Case is incomplete",
    )
  },
)
test("payroll adapters preserve unknown thresholds, explicit zero, versions and history offsets", async () => {
  for (const warning_days of [null, 0]) {
    const settings = { version: 1, warning_days }
    vi.mocked(request).mockResolvedValueOnce(settings)
    expect(await payroll.getPayrollSettings(signal)).toEqual(settings)
  }
  vi.mocked(request).mockResolvedValueOnce([])
  expect(await payroll.getPayrollCycles()).toEqual([])
  const body = {
    expected_version: 1,
    warning_days: 3,
    special_deadline: null,
    special_label: null,
    special_source: null,
    reason: "Approved calendar",
  }
  await payroll.savePayrollSettings(body)
  expect(request).toHaveBeenLastCalledWith("PUT", "/api/payroll/settings", {
    body,
  })
  const cycle = {
    expected_version: 2,
    label: "November",
    period_start: "2026-11-01",
    period_end: "2026-11-14",
    cutoff: "2026-11-16T01:00:00Z",
    pay_date: "2026-11-18",
    source: "Calendar",
    active: true,
    reason: "Approved change",
  }
  await payroll.savePayrollCycle("cycle-1", cycle)
  expect(request).toHaveBeenLastCalledWith(
    "PUT",
    "/api/payroll/cycles/cycle-1",
    { body: cycle },
  )
  const risk = { case_id: 12, settings: {}, reasons: [] }
  vi.mocked(request).mockResolvedValueOnce(risk)
  expect(await payroll.getCasePayroll(12, signal)).toEqual(risk)
  await payroll.selectPayrollCycle(12, {
    expected_case_version: 3,
    cycle_id: null,
    reason: "Clear cycle",
  })
  expect(request).toHaveBeenLastCalledWith("PUT", "/api/payroll/cases/12", {
    body: { expected_case_version: 3, cycle_id: null, reason: "Clear cycle" },
  })
  await payroll.getPayrollHistory("team")
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/payroll/history/team?limit=100&offset=0",
    { signal: undefined },
  )
  await payroll.getPayrollHistory("cycle-1", 100, signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/payroll/history/cycle-1?limit=100&offset=100",
    { signal },
  )
})
test("insights use either an explicit date range or days, with encoded cycle and selected scope", async () => {
  await getTeamInsights("", 30, signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/cases/insights?scope=team&days=30",
    { signal },
  )
  await getTeamInsights("cycle +1", 30, signal, "me", {
    start: "2026-11-01",
    end: "2026-11-14",
  })
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/cases/insights?scope=me&start_date=2026-11-01&end_date=2026-11-14&cycle_id=cycle+%2B1",
    { signal },
  )
})
test.each([
  new Error("summary unavailable"),
  new ApiError(500, "UNAVAILABLE", "Down", {}, undefined, {}),
])("optional summary failure preserves the paginated list", async (cause) => {
  vi.mocked(request).mockImplementation(async (_method, path) => {
    if (path.startsWith("/api/cases/summary")) throw cause
    return path === "/api/cases/owners" ? [] : { items: [] }
  })
  expect(
    await loadList(
      { ...emptyView, stage: "Paid", owner: "owner", q: "query" },
      signal,
    ),
  ).toEqual({ page: { items: [] }, summary: null, owners: [] })
  expect(
    vi
      .mocked(request)
      .mock.calls.find((call) => call[1].startsWith("/api/cases/summary"))![1],
  ).not.toContain("stage=")
})
test.each([401, 403])(
  "summary authorization %s cannot be downgraded to an optional error",
  async (status) => {
    const cause = new ApiError(status, "AUTH", "Denied", {}, undefined, {})
    vi.mocked(request).mockRejectedValue(cause)
    await expect(loadList(emptyView, signal)).rejects.toBe(cause)
  },
)
test("aborted summary errors remain cancellation failures", async () => {
  const controller = new AbortController()
  controller.abort()
  const cause = new Error("aborted")
  vi.mocked(request).mockImplementation(async (_method, path) => {
    if (path.startsWith("/api/cases/summary")) throw cause
    return []
  })
  await expect(loadList(emptyView, controller.signal)).rejects.toBe(cause)
})
test.each(["CSV", "xlsx", "pdf"])(
  "comparison %s inspection encodes binary bytes losslessly and passes cancellation",
  async (extension) => {
    const bytes = Uint8Array.from({ length: 20_000 }, (_, i) => i % 256)
    const file = new File([bytes], `source.${extension}`)
    await inspectComparisonFile(file, signal)
    expect(request).toHaveBeenCalledWith(
      "POST",
      "/api/file-comparison/inspect",
      {
        body: {
          file_name: file.name,
          file_format: extension.toLowerCase(),
          content_base64: Buffer.from(bytes).toString("base64"),
        },
        signal,
      },
    )
  },
)
test.each([
  new File(["x"], "bad.txt"),
  new File([], "empty.csv"),
  new File([new Uint8Array(1024 * 1024 + 1)], "large.xlsx"),
])("invalid comparison file is rejected before upload", async (file) => {
  await expect(inspectComparisonFile(file)).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})
test("comparison request preserves reviewed file groups and manual attribution", async () => {
  const body: FileComparisonInput = {
    expected: [],
    actual: [],
    match_fields: ["reference"],
    manual_groups: [
      {
        expected_ids: ["f0:1"],
        actual_ids: ["f1:2"],
        reason: "Reviewed source",
      },
    ],
  }
  await compareFiles(body, signal)
  expect(request).toHaveBeenCalledWith("POST", "/api/file-comparison/compare", {
    body,
    signal,
  })
})
test.each(["CSV", "XLSX"])(
  "payment %s inspection and preview preserve exact bytes and source context",
  async (extension) => {
    const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 256)
    const file = new File([bytes], `ledger.${extension}`)
    const content_base64 = Buffer.from(bytes).toString("base64")
    expect(toBase64(bytes)).toBe(content_base64)
    await inspectPaymentFile(file, signal)
    expect(request).toHaveBeenLastCalledWith(
      "POST",
      "/api/payment-intake/inspect",
      {
        body: {
          file_name: file.name,
          file_format: extension.toLowerCase(),
          content_base64,
        },
        signal,
      },
    )
    await previewPaymentFile(context, file, signal)
    expect(request).toHaveBeenLastCalledWith(
      "POST",
      "/api/payment-intake/previews",
      {
        body: {
          ...context,
          file_name: file.name,
          file_format: extension.toLowerCase(),
          content_base64,
        },
        signal,
      },
    )
    await getPaymentPreview("batch /1", signal)
    expect(request).toHaveBeenLastCalledWith(
      "GET",
      "/api/payment-intake/batch%20%2F1",
      { signal },
    )
    const body = { selected_row_ids: ["r1"], keep_separate_row_ids: [] }
    await confirmPayments("batch /1", body)
    expect(request).toHaveBeenLastCalledWith(
      "POST",
      "/api/payment-intake/batch%20%2F1/confirm",
      { body },
    )
  },
)
test("policy adapters preserve versioned preview and publication identities", async () => {
  await policyServices.catalog(signal)
  expect(request).toHaveBeenLastCalledWith("GET", "/api/settings/policies", {
    signal,
  })
  await policyServices.history("review", 100, signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/settings/policies/review/history?limit=100&offset=100",
    { signal },
  )
  const body = {
    expected_draft_version: 1,
    expected_policy_version: 2,
    values: { kind: "review" as const },
    reason: "Reviewed policy",
    effective_at: null,
  }
  await policyServices.preview("draft /1", body)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/settings/policies/drafts/draft%20%2F1/preview",
    { body },
  )
  await policyServices.readPreview("preview /1")
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/settings/policies/previews/preview%20%2F1",
  )
  const publication = {
    submission_id: "fixed-operation",
    preview_sha256: "hash",
    confirmed: true as const,
  }
  await policyServices.publish("preview /1", publication)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/settings/policies/previews/preview%20%2F1/publish",
    { body: publication },
  )
})
test("advertised optional financial actions use only their supplied endpoints and fixed versions", async () => {
  const services = createWorkflowServices({
    version: "phase3-v1",
    workspace: "/api/w",
    save_draft: "/api/d",
    preview: "/api/p",
    confirm: "/api/c",
    review: "/api/r",
    operations: "/api/o?scope=case",
    lifecycle_actions: "/api/l",
    record_paid: "/api/paid",
    complete: "/api/complete",
    reopen: "/api/reopen",
    compare: "/api/compare",
  })
  await services.lifecycle!(signal)
  expect(request).toHaveBeenLastCalledWith("GET", "/api/l", { signal })
  const paid = {
    operation_id: "op",
    expected_version: 2,
    evidence_ids: ["evidence"],
  }
  await services.recordPaid!(paid)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/paid", { body: paid })
  const complete = { operation_id: "op-2", expected_version: 3 }
  await services.complete!(complete)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/complete", {
    body: complete,
  })
  const reopen = {
    operation_id: "op-3",
    expected_version: 4,
    reason: "New source",
    payment_invalidated: true,
  }
  await services.reopen!(reopen)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/reopen", {
    body: reopen,
  })
  const compare = { operation_id: "op-4", expected_case_version: 5 }
  await services.compare!(compare)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/compare", {
    body: compare,
  })
  await services.operation("a/b &c", signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/o?scope=case&operation_id=a%2Fb%20%26c",
    { signal },
  )
})
test("lifecycle services remain available before an allocation workspace exists", async () => {
  const services = createLifecycleServices(12)
  await services.lifecycle!(signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/cases/12/financial-actions",
    { signal },
  )
  await services.recordPaid!({
    operation_id: "paid",
    expected_version: 1,
    evidence_ids: [],
  })
  await services.complete!({ operation_id: "complete", expected_version: 2 })
  await services.reopen!({
    operation_id: "reopen",
    expected_version: 3,
    reason: "New evidence",
    payment_invalidated: false,
  })
  await services.operation("op/1", signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/case-financial-operations/op%2F1",
    { signal },
  )
  expect(() => createLifecycleServices(0)).toThrow("Invalid Case")
  expect(() => createLifecycleServices(1.5)).toThrow("Invalid Case")
  expect(() => createPaymentWorkflowServices("../invalid")).toThrow(
    "Invalid payment source",
  )
  await createPaymentWorkflowServices("payment-1").workspace(signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/actual-payments/payment-1/workflow/workspace",
    { signal },
  )
})
test("phase 2 adapter maps saved case availability and policy wire names without losing versions", async () => {
  const services = createPhase2Services(identity)
  vi.mocked(request).mockResolvedValue(caseRecord())
  expect((await services.getAvailability(12, signal)).caseId).toBe(12)
  const input = {
    expectedVersion: 2,
    submissionId: "submission",
    reason: "Retain history",
  }
  await services.deprecate(12, input)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/cases/12/deprecate", {
    body: { expected_version: 2, reason: "Retain history" },
  })
  await services.restore!(12, input)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/cases/12/restore", {
    body: { expected_version: 2, reason: "Retain history" },
  })
  const wire = {
    version: 2,
    confirmed: true,
    amount_basis: "absolute_variance",
    currency: "AUD",
    threshold: "100.00",
    boundary: "greater_than",
    permissions: { can_edit: true },
    updated_at: null,
    updated_by: null,
    audit_reference: "audit",
  }
  vi.mocked(request).mockResolvedValue(wire)
  expect(await services.getReviewConfiguration(signal)).toMatchObject({
    version: 2,
    amountBasis: "absolute_variance",
    auditReference: "audit",
    permissions: { canEdit: true, canConfirm: true },
  })
  await services.saveReviewConfiguration({ ...input, threshold: "100.00" })
  expect(request).toHaveBeenLastCalledWith("PUT", "/api/review-policy", {
    body: {
      expected_version: 2,
      submission_id: "submission",
      threshold: "100.00",
      reason: "Retain history",
    },
  })
  await services.confirmReviewConfiguration!({
    ...input,
    threshold: "100.00",
    amountBasis: "absolute_variance",
    currency: "AUD",
    boundary: "greater_than",
    confirmationReference: "Approved policy",
  })
  expect(request).toHaveBeenLastCalledWith(
    "PUT",
    "/api/review-policy/confirmation",
    {
      body: expect.objectContaining({
        confirmation_reference: "Approved policy",
        amount_basis: "absolute_variance",
        expected_version: 2,
      }),
    },
  )
  vi.mocked(request).mockResolvedValue({
    case_id: 12,
    case_version: 3,
    configuration_version: 2,
    decision: "required",
    explanation: "Review",
    evaluated_amount: "101.00",
    currency: "AUD",
    independent_reviewer: true,
  })
  expect(await services.getReviewEvaluation(12, signal)).toMatchObject({
    caseId: 12,
    caseVersion: 3,
    configurationVersion: 2,
    evaluatedAmount: "101.00",
    independentReviewer: true,
  })
  await services.latePaymentPolicy!.read(signal)
  expect(request).toHaveBeenLastCalledWith("GET", "/api/late-payment-policy", {
    signal,
  })
  const late = {
    expected_version: 1,
    follow_up_after_days: 3,
    reason: "Approved threshold",
    decision_reference: "Policy 1",
  }
  await services.latePaymentPolicy!.save(late)
  expect(request).toHaveBeenLastCalledWith("PUT", "/api/late-payment-policy", {
    body: late,
  })
})

test("case reads preserve abort signals and action history rejects a different Case", async () => {
  for (const [read, path] of [
    [details.getCase, ""],
    [details.getCaseHistory, "/history"],
    [details.getCaseBlockers, "/blockers"],
  ] as const) {
    await read(12, signal)
    expect(request).toHaveBeenLastCalledWith("GET", `/api/cases/12${path}`, {
      signal,
    })
  }
  await details.getTransferRecipients(signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/cases/transfer-recipients",
    { signal },
  )
  for (const response of [null, {}, [{ case_id: 13 }]]) {
    vi.mocked(request).mockResolvedValueOnce(response)
    await expect(details.getCaseActions(12, signal)).rejects.toThrow(
      "Action history for this Case is incomplete",
    )
  }
  const response = [{ case_id: 12 }]
  vi.mocked(request).mockResolvedValueOnce(response)
  expect(await details.getCaseActions(12)).toEqual(response)
})
test("case writes retain optimistic versions, submission identities and evidence", async () => {
  const patch = { expected_version: 3, agreed_rate: "125.00" }
  await details.patchCase(12, patch)
  expect(request).toHaveBeenLastCalledWith("PATCH", "/api/cases/12", {
    body: patch,
  })
  const blocker = {
    expected_version: 3,
    description: "Missing evidence",
    kind: "business_exception" as const,
  }
  await details.addBlocker(12, blocker)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/cases/12/blockers", {
    body: blocker,
  })
  const update = {
    expected_version: 4,
    resolved: true as const,
    resolution_note: "Reviewed evidence",
    evidence_ids: ["e-1"],
    submission_id: "submit-1",
  }
  await details.updateBlocker(12, 5, update)
  expect(request).toHaveBeenLastCalledWith(
    "PATCH",
    "/api/cases/12/blockers/5",
    { body: update },
  )
  const review = {
    expected_version: 5,
    submission_id: "review-1",
    decision: "approve" as const,
    note: "Independently reviewed",
    note_format: "markdown" as const,
  }
  await details.reviewBlocker(12, 5, review)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/cases/12/blockers/5/review",
    { body: review },
  )
  await details.withdrawBlockerResolution(12, 5, review)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/cases/12/blockers/5/withdraw",
    { body: review },
  )
  const transfer = {
    expected_version: 6,
    new_owner_user_id: "owner-2",
    reason: "Approved handover",
  }
  await details.transferCase(12, transfer)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/cases/12/transfer", {
    body: transfer,
  })
  const action = {
    expected_version: 7,
    description: "Follow up",
    deadline: null,
    deadline_source: null,
  }
  await details.recordCaseAction(12, action)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/cases/12/actions", {
    body: action,
  })
  await details.editCaseAction(12, 8, action)
  expect(request).toHaveBeenLastCalledWith("PATCH", "/api/cases/12/actions/8", {
    body: action,
  })
  const completion = { expected_version: 8, note: "Done" }
  await details.completeCaseAction(12, 8, completion)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/cases/12/actions/8/complete",
    { body: completion },
  )
})
test("email adapters encode source identities and preserve original downloads and human review", async () => {
  await email.listEmails(25, signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/email-intake?limit=25&offset=25",
    { signal },
  )
  await email.getEmail("mail /1", signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/email-intake/mail%20%2F1",
    { signal },
  )
  await email.intakeConfiguration(signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/email-intake/configuration",
    { signal },
  )
  await email.sendMockEmail("delivery-1")
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/email-intake/mock-deliveries",
    { body: { delivery_id: "delivery-1" } },
  )
  await email.sendSmtpSample("duplicate")
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/email-intake/smtp-samples",
    { body: { kind: "duplicate" } },
  )
  const body = {
    reviewed_csv: "Payment Reference\nREF-A",
    review_note: "Reviewed literal",
  }
  await email.previewEmail("mail /1", body)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/email-intake/mail%20%2F1/previews",
    { body },
  )
  await email.emailDownload("mail /1", undefined, signal)
  expect(requestBlob).toHaveBeenLastCalledWith(
    "/api/email-intake/mail%20%2F1/original",
    signal,
  )
  await email.emailDownload("mail /1", "part /2", signal)
  expect(requestBlob).toHaveBeenLastCalledWith(
    "/api/email-intake/mail%20%2F1/parts/part%20%2F2/content",
    signal,
  )
  expect(email.emailUrl()).toBe("/?view=imports&source=email")
  expect(email.emailUrl("a/b")).toBe("/?view=imports&source=email&email=a%2Fb")
  expect(email.emailPreviewUrl("a/b", "c+d")).toBe(
    "/?view=imports&email=a%2Fb&batch=c%2Bd",
  )
  await email.getExtraction("mail /1", signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/email-intake/mail%20%2F1/extraction",
    { signal },
  )
  const candidates = {
    extraction_version: "v1",
    source_sha256: "hash",
    rows: [],
    review_note: "Explicit review",
  }
  await email.previewCandidates("mail /1", candidates)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/email-intake/mail%20%2F1/candidate-previews",
    { body: candidates },
  )
})
test("EA lifecycle commands retain version constraints and original approval evidence", async () => {
  const draft: rules.RuleDraft = {
    version: "2026.1",
    ea_rate: "100.00",
    effective_from: "2026-01-01",
    effective_to: "2026-12-31",
    business_validation_status: "confirmed",
    source_reference: "Approved EA",
    reason: "Reviewed",
  }
  const action = { expected_lifecycle_version: 2, reason: "Approved" }
  await rules.listSupervisorRules(signal)
  expect(request).toHaveBeenLastCalledWith("GET", "/api/supervisor/ea-rules", {
    signal,
  })
  await rules.createSupervisorRule(draft)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/supervisor/ea-rules", {
    body: draft,
  })
  for (const [fn, path] of [
    [rules.validateSupervisorRule, "validate"],
    [rules.publishSupervisorRule, "publish"],
    [rules.retireSupervisorRule, "retire"],
  ] as const) {
    await fn(7, action)
    expect(request).toHaveBeenLastCalledWith(
      "POST",
      `/api/supervisor/ea-rules/7/${path}`,
      { body: action },
    )
  }
  const successor = { ...draft, ...action }
  await rules.supersedeSupervisorRule(7, successor)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/supervisor/ea-rules/7/supersede",
    { body: successor },
  )
  await rules.listRuleLifecycle(7, signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/supervisor/ea-rules/7/history",
    { signal },
  )
  await rules.getCheckpointStatus(signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/supervisor/ea-rules/checkpoint-status",
    { signal },
  )
})
test("batch adapters keep caller operation identity and exact selected IDs", async () => {
  await batches.loadBatchOverview(signal)
  expect(request).toHaveBeenLastCalledWith("GET", "/api/payment-batch", {
    signal,
  })
  for (const [fn, path] of [
    [batches.matchPayments, "match"],
    [batches.reconcilePayments, "reconcile"],
  ] as const) {
    await fn("fixed-op", ["p1", "p2"])
    expect(request).toHaveBeenLastCalledWith(
      "POST",
      `/api/payment-batch/${path}`,
      { body: { operation_id: "fixed-op", payment_ids: ["p1", "p2"] } },
    )
  }
  await batches.completeCases("fixed-op", [12, 13])
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/payment-batch/complete",
    { body: { operation_id: "fixed-op", case_ids: [12, 13] } },
  )
})

test("advertised workspace commands preserve draft and preview versions", async () => {
  const routes = {
    version: "phase3-v1" as const,
    workspace: "/api/w",
    save_draft: "/api/d",
    preview: "/api/p",
    confirm: "/api/c",
    review: "/api/r",
    operations: "/api/o",
  }
  const services = createWorkflowServices(routes)
  const draft = {
    operation_id: "save-1",
    expected_draft_version: 0,
    draft_id: null,
    source_version: "v1",
    allocation_version: 2,
    lines: [],
    reason: "Check source",
  }
  await services.saveDraft(draft)
  expect(request).toHaveBeenLastCalledWith("PUT", "/api/d", { body: draft })
  await services.preview(
    { id: "draft-1", version: 3 } as Parameters<typeof services.preview>[0],
    signal,
  )
  expect(request).toHaveBeenLastCalledWith("POST", "/api/p", {
    signal,
    body: { draft_id: "draft-1", expected_draft_version: 3 },
  })
  const review = {
    operation_id: "review-1",
    proposal_id: "proposal-1",
    expected_version: 4,
    decision: "approve" as const,
    reason: "Evidence confirmed",
  }
  await services.review(review)
  expect(request).toHaveBeenLastCalledWith("POST", "/api/r", { body: review })
  expect(() =>
    createWorkflowServices({ ...routes, version: "future" as "phase3-v1" }),
  ).toThrow("Unsupported payment workflow version.")
})

test.each([
  ["proof.PDF", "", "application/pdf"],
  ["image.PNG", "", "image/png"],
  ["photo.jpg", "", "image/jpeg"],
  ["proof.pdf", "application/custom", "application/custom"],
])(
  "evidence upload retains filename and correct media type for %s / %s",
  async (name, type, contentType) => {
    const file = new File(["synthetic content"], name, { type })
    await evidence.uploadEvidence(12, file, signal)
    expect(request).toHaveBeenLastCalledWith(
      "POST",
      `/api/cases/12/evidence?filename=${encodeURIComponent(name)}`,
      { file, signal, headers: { "Content-Type": contentType } },
    )
  },
)

test.each([["image/png", "2", true], ["application/pdf", "2", false], ["image/jpeg", "0", false]] as const)("evidence preview validates image type and page count: %s/%s", async (type, count, valid) => {
  vi.mocked(requestBlob).mockImplementationOnce(async (_p, _s, headers) => { headers?.(new Headers({ 'X-Preview-Pages': count })); return new Blob(['image'], { type }) })
  const call = evidence.evidencePreview(12, 'evidence /1', 2, signal)
  if (valid) expect((await call).pages).toBe(2); else await expect(call).rejects.toThrow('private preview')
  expect(requestBlob).toHaveBeenCalledWith('/api/cases/12/evidence/evidence%20%2F1/preview?page=2', signal, expect.any(Function))
})

test("payment source, email preview and independent review adapters preserve the advertised scope", async () => {
  await loadPaymentSources("all", 40, signal)
  expect(request).toHaveBeenLastCalledWith(
    "GET",
    "/api/payment-sources?view=all&limit=20&offset=40",
    { signal },
  )
  const preview = {
    source_sha256: "hash",
    extraction_version: "v1",
    rows: [{ candidate_id: "candidate", values: { amount: "100.00" } }],
    review_note: "Reviewed",
  }
  await previewPaymentEmail("message /1", context, preview)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/payment-intake/email/message%20%2F1/previews",
    { body: { ...context, ...preview } },
  )
  const decision = {
    expected_version: 3,
    submission_id: "submission",
    decision: "approve" as const,
    note: "Checked",
    note_format: "markdown" as const,
  }
  await reviewInvestigation(12, "entry /1", decision)
  expect(request).toHaveBeenLastCalledWith(
    "POST",
    "/api/cases/12/reconciliation/investigations/entry%20%2F1/review",
    { body: decision },
  )
})
