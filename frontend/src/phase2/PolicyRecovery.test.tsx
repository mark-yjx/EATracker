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
import DelayDetailsPanel from "./DelayDetailsPanel.tsx"
import ReviewSettingsPanel from "./ReviewSettingsPanel.tsx"
import LatePaymentSettings from "./LatePaymentSettings.tsx"
import { patchCase, type CaseRecord } from "../api/caseDetails.ts"
import type {
  LatePaymentPolicy,
  Phase2Services,
  ReviewConfiguration,
} from "./contracts.ts"
import { caseRecord, deferred } from "../test/fixtures.ts"

vi.mock("../api/caseDetails.ts", async (original) => ({
  ...(await original<typeof import("../api/caseDetails.ts")>()),
  patchCase: vi.fn(),
}))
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
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  ),
}))
vi.mock("../policies/PolicyDashboard.tsx", () => ({
  default: () => <p>Versioned policy publication</p>,
}))
const config = (
  patch: Partial<ReviewConfiguration> = {},
): ReviewConfiguration => ({
  version: 1,
  confirmed: true,
  amountBasis: "absolute_variance",
  currency: "AUD",
  threshold: "100.00",
  boundary: "greater_than",
  permissions: { canEdit: true, canConfirm: true },
  updatedAt: "2026-11-14T01:00:00Z",
  updatedBy: "Admin",
  auditReference: "audit-1",
  ...patch,
})
const late = (patch: Partial<LatePaymentPolicy> = {}): LatePaymentPolicy => ({
  version: 1,
  configured: true,
  follow_up_after_days: 3,
  day_basis: "sydney_calendar_days",
  decision_reference: "Policy 1",
  reason: "Approved",
  updated_at: "2026-11-14T01:00:00Z",
  updated_by: "Admin",
  ...patch,
})
const api = (): Phase2Services => ({
  getAvailability: vi.fn(),
  deprecate: vi.fn(),
  getReviewConfiguration: vi.fn().mockResolvedValue(config()),
  saveReviewConfiguration: vi
    .fn()
    .mockResolvedValue(
      config({ version: 2, threshold: "200.00", auditReference: "audit-2" }),
    ),
  confirmReviewConfiguration: vi
    .fn()
    .mockResolvedValue(config({ version: 2, auditReference: "audit-2" })),
  getReviewEvaluation: vi.fn(),
})
const lateApi = (): NonNullable<Phase2Services["latePaymentPolicy"]> => ({
  canEdit: true,
  read: vi.fn().mockResolvedValue(late()),
  save: vi.fn().mockResolvedValue(late({ version: 2 })),
})
const change = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const dueRecord = (
  state: NonNullable<CaseRecord["late_payment"]>["state"] = "late",
): CaseRecord => ({
  ...caseRecord(),
  late_payment: {
    state,
    expected_payment_date: null,
    expected_payment_date_source: null,
    elapsed_days: null,
    follow_up_after_days: null,
    day_basis: "sydney_calendar_days",
    policy_version: null,
  },
})
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(patchCase).mockResolvedValue(caseRecord())
})
afterEach(cleanup)
const editDate = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Edit expected payment date evidence" }),
  )
const saveDate = () =>
  fireEvent.submit(
    screen.getByRole("form", { name: "Expected payment date evidence" }),
  )

test("delay evidence is absent without a late-payment assessment", () => {
  const view = render(
    <DelayDetailsPanel
      record={caseRecord()}
      locked={false}
      onRecord={vi.fn()}
    />,
  )
  expect(view.container.textContent).toBe("")
})
test.each(["not_late", "not_applicable", "paid_on_time", "paid"] as const)(
  "quiet %s state still permits evidenced date editing",
  async (state) => {
    const onRecord = vi.fn()
    render(
      <DelayDetailsPanel
        record={dueRecord(state)}
        locked={false}
        onRecord={onRecord}
      />,
    )
    expect(screen.getByRole("status")).toBeTruthy()
    editDate()
    change("Expected payment date (DD/MM/YYYY)", "20/11/2026")
    change("Payment date evidence source", "  Approved payroll memo  ")
    saveDate()
    await waitFor(() => expect(onRecord).toHaveBeenCalledOnce())
    expect(patchCase).toHaveBeenCalledWith(12, {
      expected_version: 1,
      expected_payment_date: "2026-11-20",
      expected_payment_date_source: "Approved payroll memo",
    })
  },
)
test("date evidence requires a valid paired date and source and can explicitly clear both", async () => {
  const onRecord = vi.fn()
  render(
    <DelayDetailsPanel
      record={dueRecord()}
      locked={false}
      onRecord={onRecord}
    />,
  )
  editDate()
  change("Expected payment date (DD/MM/YYYY)", "31/02/2026")
  saveDate()
  expect(screen.getByRole("alert")).toBeTruthy()
  change("Expected payment date (DD/MM/YYYY)", "20/11/2026")
  saveDate()
  expect(screen.getByRole("alert").textContent).toContain(
    "date and its evidence source together",
  )
  change("Expected payment date (DD/MM/YYYY)", "")
  change("Payment date evidence source", "Source without date")
  saveDate()
  expect(patchCase).not.toHaveBeenCalled()
  change("Payment date evidence source", "")
  saveDate()
  await waitFor(() => expect(onRecord).toHaveBeenCalledOnce())
  expect(patchCase).toHaveBeenLastCalledWith(12, {
    expected_version: 1,
    expected_payment_date: null,
    expected_payment_date_source: null,
  })
})
test("opening and cancelling date evidence uses the current Case version and retained fields", () => {
  const record = {
    ...dueRecord(),
    version: 3,
    expected_payment_date: "2026-11-20",
    expected_payment_date_source: "Approved memo",
  }
  render(
    <DelayDetailsPanel record={record} locked={false} onRecord={vi.fn()} />,
  )
  editDate()
  expect(
    screen.getByLabelText("Expected payment date (DD/MM/YYYY)"),
  ).toHaveProperty("value", "20/11/2026")
  change("Payment date evidence source", "Unsaved")
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  editDate()
  expect(screen.getByLabelText("Payment date evidence source")).toHaveProperty(
    "value",
    "Approved memo",
  )
})
test.each([new Error("Write result unknown"), null])(
  "uncertain date evidence cannot be resubmitted without reloading",
  async (cause) => {
    vi.mocked(patchCase).mockRejectedValue(cause)
    render(
      <DelayDetailsPanel
        record={dueRecord()}
        locked={false}
        onRecord={vi.fn()}
      />,
    )
    editDate()
    saveDate()
    expect((await screen.findByRole("alert")).textContent).toBe(
      cause instanceof Error ? cause.message : "Save outcome unavailable.",
    )
    saveDate()
    expect(patchCase).toHaveBeenCalledOnce()
    expect(
      screen.getByRole("link", {
        name: "Reload the Case to verify the result before another write",
      }),
    ).toBeTruthy()
  },
)
test("pending or externally locked date edits never create a second write", async () => {
  const pending = deferred<CaseRecord>()
  vi.mocked(patchCase).mockReturnValue(pending.promise)
  const props = { record: dueRecord(), onRecord: vi.fn() }
  const view = render(<DelayDetailsPanel {...props} locked={false} />)
  editDate()
  view.rerender(<DelayDetailsPanel {...props} locked />)
  saveDate()
  expect(patchCase).not.toHaveBeenCalled()
  view.rerender(<DelayDetailsPanel {...props} locked={false} />)
  saveDate()
  saveDate()
  expect(patchCase).toHaveBeenCalledOnce()
  await act(async () => pending.resolve(caseRecord()))
})
test("historical delay facts remain readable while archived cases hide date edits", () => {
  const record = {
    ...dueRecord("paid_late"),
    archived: true,
    owner_display_name: null,
    owner_needs_assignment: true,
    late_payment: {
      ...dueRecord().late_payment!,
      state: "paid_late" as const,
      expected_payment_date: "2026-11-01",
      expected_payment_date_source: "**Approved calendar**",
      elapsed_days: 13,
      follow_up_after_days: 3,
    },
  }
  const view = render(
    <DelayDetailsPanel record={record} locked onRecord={vi.fn()} />,
  )
  expect(
    screen.getByText("Paid late — historical lateness retained"),
  ).toBeTruthy()
  expect(screen.getByText("13 Sydney calendar days")).toBeTruthy()
  expect(screen.getByText("3 Sydney calendar days")).toBeTruthy()
  expect(
    screen.queryByRole("button", {
      name: "Edit expected payment date evidence",
    }),
  ).toBeNull()
  view.rerender(
    <DelayDetailsPanel
      record={{ ...dueRecord("paid"), deprecated: true }}
      locked
      onRecord={vi.fn()}
    />,
  )
  expect(screen.queryByRole("button")).toBeNull()
})

async function setupReview(services = api()) {
  const view = render(<ReviewSettingsPanel services={services} />)
  await screen.findByRole("form")
  return { view, services }
}
function fillThreshold() {
  change(/Threshold amount/, "200.00")
  change("Reason for threshold change", "Approved threshold")
}
const saveThreshold = () => fireEvent.submit(screen.getByRole("form"))
test.each([new Error("Policy unavailable"), null])(
  "review policy loading can recover after an explicit read retry",
  async (cause) => {
    const services = api()
    vi.mocked(services.getReviewConfiguration).mockRejectedValueOnce(cause)
    render(<ReviewSettingsPanel services={services} />)
    expect((await screen.findByRole("alert")).textContent).toBe(
      cause instanceof Error
        ? cause.message
        : "Review settings are unavailable.",
    )
    fireEvent.click(
      screen.getByRole("button", { name: "Reload saved settings" }),
    )
    await screen.findByRole("form")
  },
)
test.each(["0", "-1", "01", "1.001", "1000000000000"])(
  "invalid exact-decimal threshold %s is not sent",
  async (amount) => {
    const { services } = await setupReview()
    fillThreshold()
    change(/Threshold amount/, amount)
    saveThreshold()
    expect(screen.getByRole("alert").textContent).toContain("positive amount")
    expect(services.saveReviewConfiguration).not.toHaveBeenCalled()
  },
)
test("threshold reason must be present and within its length limit", async () => {
  const { services } = await setupReview()
  change(/Threshold amount/, "200.00")
  saveThreshold()
  expect(screen.getByRole("alert").textContent).toContain("reason within 1,000")
  change("Reason for threshold change", "x".repeat(1001))
  saveThreshold()
  expect(services.saveReviewConfiguration).not.toHaveBeenCalled()
})
test("initial policy confirmation needs an authorised basis, boundary, currency, reference and acknowledgement", async () => {
  const services = api()
  vi.mocked(services.getReviewConfiguration).mockResolvedValue(
    config({
      confirmed: false,
      threshold: null,
      amountBasis: null,
      boundary: null,
      currency: null,
    }),
  )
  await setupReview(services)
  fillThreshold()
  saveThreshold()
  expect(screen.getByRole("alert").textContent).toContain(
    "Confirm the authorised amount basis",
  )
  change("Amount basis", "actual_payment_amount")
  change("Currency", "aud")
  change("Threshold boundary", "greater_than_or_equal")
  change("Approved decision reference", "  Approved decision  ")
  fireEvent.click(screen.getByRole("checkbox"))
  saveThreshold()
  await screen.findByText(/Review settings saved/)
  expect(services.confirmReviewConfiguration).toHaveBeenCalledWith(
    expect.objectContaining({
      amountBasis: "actual_payment_amount",
      boundary: "greater_than_or_equal",
      currency: "AUD",
      confirmationReference: "Approved decision",
      threshold: "200.00",
    }),
  )
})
test.each([
  config({ version: 1 }),
  config({ version: 2, auditReference: null }),
])(
  "a threshold response must include a newer audited version",
  async (value) => {
    const services = api()
    vi.mocked(services.saveReviewConfiguration).mockResolvedValue(value)
    await setupReview(services)
    fillThreshold()
    saveThreshold()
    await screen.findByText(
      "The persisted, audited configuration could not be confirmed.",
    )
    expect(
      screen
        .getByRole("button", { name: "Save review settings" })
        .matches(":disabled"),
    ).toBe(true)
  },
)
test("non-Error threshold failure freezes the retained draft until saved settings are read", async () => {
  const services = api()
  vi.mocked(services.saveReviewConfiguration).mockRejectedValue(null)
  await setupReview(services)
  fillThreshold()
  saveThreshold()
  await screen.findByText("The save could not be confirmed.")
  saveThreshold()
  expect(services.saveReviewConfiguration).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole("button", { name: "Reload saved settings" }))
  await screen.findByRole("form")
  expect(screen.getByLabelText(/Threshold amount/)).toHaveProperty(
    "value",
    "100.00",
  )
})
test.each(["read-success", "read-error", "save-success", "save-error"])(
  "unmounted review settings ignore late %s",
  async (outcome) => {
    const services = api()
    const pending = deferred<ReviewConfiguration>()
    let view: ReturnType<typeof render>
    if (outcome.startsWith("read")) {
      vi.mocked(services.getReviewConfiguration).mockReturnValue(
        pending.promise,
      )
      view = render(<ReviewSettingsPanel services={services} />)
    } else {
      vi.mocked(services.saveReviewConfiguration).mockReturnValue(
        pending.promise,
      )
      view = (await setupReview(services)).view
      fillThreshold()
      saveThreshold()
      saveThreshold()
      expect(services.saveReviewConfiguration).toHaveBeenCalledOnce()
    }
    view.unmount()
    await act(async () =>
      outcome.endsWith("error")
        ? pending.reject("late")
        : pending.resolve(config({ version: 2 })),
    )
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
test("live settings delegate to the versioned publication dashboard", () => {
  const services = api()
  services.policySettings = {
    catalog: vi.fn(),
    history: vi.fn(),
    preview: vi.fn(),
    readPreview: vi.fn(),
    publish: vi.fn(),
  }
  const view = render(<ReviewSettingsPanel services={services} />)
  expect(screen.getByText("Versioned policy publication")).toBeTruthy()
  expect(services.getReviewConfiguration).not.toHaveBeenCalled()
  view.rerender(
    <LatePaymentSettings
      services={{ ...lateApi(), policySettings: services.policySettings }}
    />,
  )
  expect(screen.getByText("Versioned policy publication")).toBeTruthy()
})
test("review settings without write permission preserve the saved policy for inspection", async () => {
  const services = api()
  vi.mocked(services.getReviewConfiguration).mockResolvedValue(
    config({
      amountBasis: "Legacy basis",
      permissions: { canEdit: false },
      updatedAt: null,
      updatedBy: null,
      boundary: "greater_than_or_equal",
    }),
  )
  render(<ReviewSettingsPanel services={services} />)
  await screen.findByText(
    "Your current permissions allow viewing these settings only.",
  )
  expect(screen.getByText("Legacy basis")).toBeTruthy()
  expect(screen.getByText("At or above threshold")).toBeTruthy()
  expect(screen.queryByRole("form")).toBeNull()
})
test.each(["read-success", "read-error", "save-success", "save-error"])(
  "unmounted delayed-payment policy ignores late %s",
  async (outcome) => {
    const services = lateApi()
    const pending = deferred<LatePaymentPolicy>()
    if (outcome.startsWith("read"))
      vi.mocked(services.read).mockReturnValue(pending.promise)
    else vi.mocked(services.save).mockReturnValue(pending.promise)
    const view = render(<LatePaymentSettings services={services} />)
    if (outcome.startsWith("save")) {
      await screen.findByRole("form")
      change("Delay policy reason", "Approved")
      change("Delay policy decision reference", "Decision")
      fireEvent.submit(screen.getByRole("form"))
      fireEvent.submit(screen.getByRole("form"))
      expect(services.save).toHaveBeenCalledOnce()
    }
    view.unmount()
    await act(async () =>
      outcome.endsWith("error")
        ? pending.reject("late")
        : pending.resolve(late({ version: 2 })),
    )
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
test.each([null, new Error("Policy offline")])(
  "delayed-payment policy loading errors can be retried",
  async (cause) => {
    const services = lateApi()
    vi.mocked(services.read).mockRejectedValueOnce(cause)
    render(<LatePaymentSettings services={services} />)
    await screen.findByRole("alert")
    fireEvent.click(
      screen.getByRole("button", {
        name: "Reload saved delayed-payment policy",
      }),
    )
    await screen.findByRole("form")
  },
)
test("unconfirmed delayed-payment save remains frozen until reloaded", async () => {
  const services = lateApi()
  vi.mocked(services.save).mockRejectedValue(null)
  render(<LatePaymentSettings services={services} />)
  await screen.findByRole("form")
  change("Delay policy reason", "Approved")
  change("Delay policy decision reference", "Decision")
  fireEvent.submit(screen.getByRole("form"))
  await screen.findByText("Save outcome unknown.")
  fireEvent.submit(screen.getByRole("form"))
  expect(services.save).toHaveBeenCalledOnce()
})
