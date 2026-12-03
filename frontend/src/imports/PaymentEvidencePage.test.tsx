// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import type { PaymentPreview, PaymentRow } from "../api/paymentIntake.ts"
import { ApiError } from "../api/http.ts"
import { deferred } from "../test/fixtures.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"

vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  get: vi.fn(),
  confirm: vi.fn(),
  inspect: vi.fn(),
}))
vi.mock("../api/paymentIntake.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/paymentIntake.ts")>()),
  previewPaymentFile: api.preview,
  getPaymentPreview: api.get,
  confirmPayments: api.confirm,
  inspectPaymentFile: api.inspect,
}))
import PaymentEvidencePage from "./PaymentEvidencePage.tsx"

const row = (id: string, extra: Partial<PaymentRow> = {}): PaymentRow => ({
  row_id: id,
  row_number: 1,
  location: `Row ${id}`,
  status: "new",
  selectable: true,
  selected_by_default: true,
  requires_decision: false,
  original: {},
  values: { amount: "100.00" },
  normalizations: [],
  errors: {},
  issues: [],
  provenance: {},
  external_row_id: null,
  reliable_identity: true,
  match_payment_id: null,
  similar_payment_ids: [],
  similar_row_numbers: [],
  case_matches: [],
  decision: null,
  actual_payment_id: null,
  ...extra,
})
const preview = (
  rows: PaymentRow[],
  status: PaymentPreview["status"] = "previewed",
): PaymentPreview => ({
  id: "batch-1",
  status,
  file_name: "ledger.csv",
  file_format: "csv",
  source_name: "Ledger",
  source_context: "October",
  source_kind: "supplied",
  amount_basis: "unknown",
  currency: null,
  period_start: null,
  period_end: null,
  cutoff_at: null,
  coverage_status: "unknown",
  source_sha256: "x",
  email_message_id: null,
  review_note: null,
  row_count: rows.length,
  counts: {},
  rows,
  created_at: "2026-10-30T00:00:00Z",
  expires_at: "2026-10-31T00:00:00Z",
  confirmed_at: null,
  import_id: null,
})

beforeEach(() => {
  vi.resetAllMocks()
  window.history.replaceState(
    null,
    "",
    "/?view=imports&source=payments&payment_batch=batch-1",
  )
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

test("file inspection suggests shared values without inventing source coverage or recording payments", async () => {
  window.history.replaceState(null, "", "/?view=imports&source=payments")
  api.inspect.mockResolvedValue({
    row_count: 2,
    detected: { currency: "AUD" },
    needs_review: { period_start: "Missing from some rows" },
    previous_source: null,
  })
  render(<PaymentEvidencePage />)
  expect(screen.queryByLabelText("Source name")).toBeNull()
  const file = new File(["csv"], "ledger.csv", { type: "text/csv" })
  fireEvent.change(screen.getByLabelText("Payment file (CSV or XLSX)"), {
    target: { files: [file] },
  })
  expect(await screen.findByLabelText("Source name")).toHaveProperty(
    "value",
    "ledger.csv",
  )
  expect(screen.getByLabelText("Currency (optional)")).toHaveProperty(
    "value",
    "AUD",
  )
  expect(screen.getByLabelText("Amount basis")).toHaveProperty(
    "value",
    "unknown",
  )
  expect(screen.getByLabelText("Coverage")).toHaveProperty("value", "unknown")
  expect(api.preview).not.toHaveBeenCalled()
  expect(api.confirm).not.toHaveBeenCalled()
})

test("a late response for the previous file cannot replace the current file suggestions", async () => {
  window.history.replaceState(null, "", "/?view=imports&source=payments")
  let resolve!: (value: object) => void
  api.inspect
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    .mockResolvedValueOnce({
      row_count: 1,
      detected: {},
      needs_review: {},
      previous_source: null,
    })
  render(<PaymentEvidencePage />)
  const input = screen.getByLabelText("Payment file (CSV or XLSX)")
  fireEvent.change(input, { target: { files: [new File(["old"], "old.csv")] } })
  fireEvent.change(input, { target: { files: [new File(["new"], "new.csv")] } })
  expect(await screen.findByLabelText("Source name")).toHaveProperty(
    "value",
    "new.csv",
  )
  resolve({
    row_count: 9,
    detected: { currency: "AUD" },
    needs_review: {},
    previous_source: { source_name: "Old identity" },
  })
  await waitFor(() =>
    expect(screen.getByLabelText("Source name")).toHaveProperty(
      "value",
      "new.csv",
    ),
  )
  expect(screen.getByLabelText("Currency (optional)")).toHaveProperty(
    "value",
    "",
  )
})

test("a possible duplicate must be kept separate before evidence can be recorded", async () => {
  const dup = row("dup", {
    status: "possible_duplicate",
    requires_decision: true,
    selected_by_default: false,
    similar_row_numbers: [1],
  })
  api.get.mockResolvedValue(preview([row("new"), dup]))
  api.confirm.mockResolvedValue(preview([row("new"), dup], "confirmed"))
  render(<PaymentEvidencePage />)
  const record = await screen.findByRole("button", {
    name: "Record selected evidence",
  })
  expect(record).toHaveProperty("disabled", false)
  fireEvent.click(screen.getByRole("checkbox", { name: /Row dup/ }))
  expect(record).toHaveProperty("disabled", true)
  expect(
    screen.getByText(/Decide whether each possible duplicate/),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("checkbox", { name: /Keep separate/ }))
  expect(record).toHaveProperty("disabled", false)
  fireEvent.click(record)
  await waitFor(() =>
    expect(api.confirm).toHaveBeenCalledWith("batch-1", {
      selected_row_ids: ["new", "dup"],
      keep_separate_row_ids: ["dup"],
    }),
  )
  expect(
    await screen.findByText(/No Case was created and no Case was marked Paid/),
  ).toBeTruthy()
})

test("an unanswered confirmation is checked on the server, never sent again", async () => {
  api.get.mockResolvedValue(preview([row("new")]))
  api.confirm.mockRejectedValue(new TypeError("network"))
  render(<PaymentEvidencePage />)
  fireEvent.click(
    await screen.findByRole("button", { name: "Record selected evidence" }),
  )
  expect(
    await screen.findByText(/could not tell whether the evidence was recorded/),
  ).toBeTruthy()
  expect(
    screen.getByRole("button", { name: "Record selected evidence" }),
  ).toHaveProperty("disabled", true)
  api.get.mockResolvedValue(preview([row("new")], "confirmed"))
  fireEvent.click(screen.getByRole("button", { name: "Check this preview" }))
  expect(await screen.findByText(/Evidence recorded/)).toBeTruthy()
  expect(api.confirm).toHaveBeenCalledTimes(1)
})

test("rows that need correction cannot be selected and show their errors", async () => {
  api.get.mockResolvedValue(
    preview([
      row("bad", {
        status: "invalid",
        selectable: false,
        selected_by_default: false,
        errors: { amount: "Not a number" },
      }),
    ]),
  )
  render(<PaymentEvidencePage />)
  expect(await screen.findByText(/amount: Not a number/)).toBeTruthy()
  expect(screen.getByRole("checkbox", { name: /Row bad/ })).toHaveProperty(
    "disabled",
    true,
  )
  expect(
    screen.getByText("Select at least one row to record as payment evidence."),
  ).toBeTruthy()
})

test("ticks and a keep-separate decision are still there after a refresh", async () => {
  const dup = row("dup", {
    status: "possible_duplicate",
    requires_decision: true,
    selected_by_default: false,
  })
  api.get.mockResolvedValue(preview([row("new"), dup]))
  const first = render(<PaymentEvidencePage />)
  fireEvent.click(await screen.findByRole("checkbox", { name: /Row dup/ }))
  fireEvent.click(screen.getByRole("checkbox", { name: /Keep separate/ }))
  fireEvent.click(screen.getByRole("checkbox", { name: /Row new/ }))
  first.unmount()
  render(<PaymentEvidencePage />)
  expect(
    await screen.findByRole("checkbox", { name: /Row dup/ }),
  ).toHaveProperty("checked", true)
  expect(
    screen.getByRole("checkbox", { name: /Keep separate/ }),
  ).toHaveProperty("checked", true)
  expect(screen.getByRole("checkbox", { name: /Row new/ })).toHaveProperty(
    "checked",
    false,
  )
})

test("reopening a confirmed result ticks only what was recorded and shows the payee and date", async () => {
  const done = preview(
    [
      row("paid", {
        values: {
          amount: "100.00",
          recipient_zid: "z1234567",
          payment_date: "2026-10-20",
        },
        decision: "imported",
      }),
      row("skipped", {
        values: { amount: "55.00" },
        selected_by_default: true,
        decision: null,
      }),
    ],
    "confirmed",
  )
  api.get.mockResolvedValue(done)
  render(<PaymentEvidencePage />)
  expect(await screen.findByText(/Employee zID: z1234567/)).toBeTruthy()
  expect(screen.getByText(/Payment Date: 20 Oct 2026/)).toBeTruthy()
  expect(screen.getByRole("checkbox", { name: /Row paid/ })).toHaveProperty(
    "checked",
    true,
  )
  expect(screen.getByRole("checkbox", { name: /Row skipped/ })).toHaveProperty(
    "checked",
    false,
  )
  expect(screen.getByRole("checkbox", { name: /Row paid/ })).toHaveProperty(
    "disabled",
    true,
  )
  expect(screen.getByText("Not recorded")).toBeTruthy()
  expect(screen.getByText("Recorded as new payment evidence")).toBeTruthy()
})

const inspection = {
  file_name: "ledger.csv",
  row_count: 1,
  detected: {},
  needs_review: {},
  previous_source: null,
}
function fresh() {
  window.history.replaceState(null, "", "/?view=imports&source=payments")
  return render(<PaymentEvidencePage />)
}
function choose(file: File | null = new File(["csv"], "ledger.csv")) {
  fireEvent.change(screen.getByLabelText("Payment file (CSV or XLSX)"), {
    target: { files: file ? [file] : null },
  })
}
async function inspected() {
  api.inspect.mockResolvedValue(inspection)
  const view = fresh()
  choose()
  await screen.findByLabelText("Source name")
  return view
}
function completeContext() {
  fireEvent.change(screen.getByLabelText("Source context (ledger or export)"), {
    target: { value: "  November ledger  " },
  })
}
const submit = () =>
  fireEvent.submit(screen.getByRole("form", { name: "Payment source" }))

test("empty selection, unsupported PDF and oversized file never reach inspection", () => {
  fresh()
  choose(null)
  submit()
  expect(screen.getByRole("alert").textContent).toContain(
    "Choose a file and wait",
  )
  choose(new File(["pdf"], "letter.pdf"))
  expect(screen.getByRole("alert").textContent).toBe(
    "Choose a CSV or XLSX file.",
  )
  choose(new File([new Uint8Array(1_000_001)], "large.csv"))
  expect(screen.getByRole("alert").textContent).toContain("larger than 1 MB")
  expect(api.inspect).not.toHaveBeenCalled()
})
test.each([new Error("Inspection outage"), null])(
  "inspection failure supports explicitly rereading the same file",
  async (cause) => {
    api.inspect.mockRejectedValueOnce(cause).mockResolvedValue(inspection)
    fresh()
    choose()
    expect((await screen.findByRole("alert")).textContent).toBe(
      cause instanceof Error
        ? cause.message
        : "The request could not be completed.",
    )
    fireEvent.click(screen.getByRole("button", { name: "Read file again" }))
    await screen.findByLabelText("Source name")
    expect(api.inspect).toHaveBeenCalledTimes(2)
  },
)
test("a previous file rejection cannot replace current inspected source details", async () => {
  const old = deferred<typeof inspection>()
  api.inspect
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce({
      ...inspection,
      previous_source: {
        source_name: "Original ledger",
        source_context: "Stored export",
      },
      detected: {
        currency: "AUD",
        period_start: "2026-11-01",
        period_end: "2026-11-14",
      },
    })
  fresh()
  choose(new File(["old"], "old.csv"))
  choose(new File(["new"], "new.csv"))
  await screen.findByText(/existing source details restored/)
  await act(async () => old.reject(new Error("Old request failed")))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.getByLabelText("Source name")).toHaveProperty(
    "value",
    "Original ledger",
  )
  fireEvent.change(screen.getByLabelText("Coverage"), {
    target: { value: "complete" },
  })
  expect(screen.getByLabelText("Coverage cutoff (your timezone)")).toBeTruthy()
})
test("preview validates context, sends inspected evidence once and opens the retained preview", async () => {
  const pending = deferred<PaymentPreview>()
  api.preview.mockReturnValue(pending.promise)
  await inspected()
  submit()
  expect(screen.getByRole("alert").textContent).toContain("Enter a source name")
  completeContext()
  submit()
  submit()
  expect(api.preview).toHaveBeenCalledOnce()
  expect(api.preview).toHaveBeenCalledWith(
    expect.objectContaining({
      source_context: "November ledger",
      currency: null,
      coverage_status: "unknown",
    }),
    expect.any(File),
  )
  await act(async () => pending.resolve(preview([row("new")])))
  expect(screen.getByRole("region", { name: "Payment preview" })).toBeTruthy()
  expect(window.location.search).toContain("payment_batch=batch-1")
  expect(api.confirm).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "Start again" }))
  expect(screen.getByRole("form", { name: "Payment source" })).toBeTruthy()
  expect(window.location.search).not.toContain("payment_batch")
})
test.each([new Error("Preview unavailable"), null])(
  "preview rejection retains the source and can be corrected",
  async (cause) => {
    api.preview.mockRejectedValue(cause)
    await inspected()
    completeContext()
    submit()
    expect((await screen.findByRole("alert")).textContent).toBe(
      cause instanceof Error
        ? cause.message
        : "The request could not be completed.",
    )
    expect(
      screen.getByLabelText("Source context (ledger or export)"),
    ).toHaveProperty("value", "  November ledger  ")
  },
)
test("confirmed outcome displays its timestamp and conflicting case evidence remains visible", async () => {
  api.get.mockResolvedValue({
    ...preview(
      [
        row("conflict", {
          reliable_identity: false,
          issues: ["Review the source"],
          case_matches: [
            {
              case_id: 12,
              payment_id: "P-12",
              evidence: ["reference"],
              conflicts: ["different period"],
            },
          ],
        }),
      ],
      "confirmed",
    ),
    confirmed_at: "2026-11-14T02:00:00Z",
  })
  render(<PaymentEvidencePage />)
  expect(await screen.findByText(/Evidence recorded at/)).toBeTruthy()
  expect(screen.getByText("Review the source")).toBeTruthy()
  expect(screen.getByText(/no reliable identity/)).toBeTruthy()
  expect(screen.getByRole("link", { name: "P-12" }).getAttribute("href")).toBe(
    "/cases/12",
  )
  expect(
    screen.getByText(/Some matches conflict: different period/),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Upload another file" }))
  expect(screen.queryByRole("region", { name: "Payment preview" })).toBeNull()
})
test("expired previews require a new upload", async () => {
  api.get.mockResolvedValue(preview([row("expired")], "expired"))
  render(<PaymentEvidencePage />)
  await screen.findByText("This preview has expired. Upload the file again.")
  expect(
    screen.queryByRole("button", { name: "Record selected evidence" }),
  ).toBeNull()
})
test.each([new Error("Preview not available"), "offline"])(
  "opening a failed retained preview displays its error",
  async (cause) => {
    api.get.mockRejectedValue(cause)
    render(<PaymentEvidencePage />)
    expect((await screen.findByRole("alert")).textContent).toBe(
      cause instanceof Error
        ? cause.message
        : "The request could not be completed.",
    )
  },
)
test("definite confirmation rejection preserves editable row choices without uncertain retry", async () => {
  api.get.mockResolvedValue(preview([row("new")]))
  api.confirm.mockRejectedValue(
    new ApiError(409, "STALE_PREVIEW", "Source changed", {}, undefined, {}),
  )
  render(<PaymentEvidencePage />)
  fireEvent.click(
    await screen.findByRole("button", { name: "Record selected evidence" }),
  )
  await screen.findByText("Source changed")
  expect(
    screen.queryByRole("button", { name: "Check this preview" }),
  ).toBeNull()
  expect(
    screen.getByRole("button", { name: "Record selected evidence" }),
  ).toHaveProperty("disabled", false)
})
test("changing account resets unsubmitted duplicate decisions under the same open preview", async () => {
  let identity = {
    user: { id: "operator-1" },
    operations_team_id: "team-1",
    capabilities: ["operations"],
  }
  vi.mocked(useOptionalAuth).mockImplementation(
    () => ({ identity }) as ReturnType<typeof useOptionalAuth>,
  )
  api.get.mockResolvedValue(
    preview([
      row("dup", {
        status: "possible_duplicate",
        requires_decision: true,
        selected_by_default: false,
      }),
    ]),
  )
  const view = render(<PaymentEvidencePage />)
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Keep separate/ }),
  )
  expect(
    screen.getByRole("checkbox", { name: /Keep separate/ }),
  ).toHaveProperty("checked", true)
  identity = { ...identity, user: { id: "operator-2" } }
  view.rerender(<PaymentEvidencePage />)
  expect(
    screen.getByRole("checkbox", { name: /Keep separate/ }),
  ).toHaveProperty("checked", false)
})
test.each([
  "inspect-success",
  "inspect-error",
  "load-success",
  "load-error",
  "preview-success",
  "preview-error",
  "confirm-success",
  "confirm-error",
])("unmounted %s cannot update retained page state", async (outcome) => {
  const pending = deferred<unknown>()
  const kind = outcome.split("-")[0]
  let view: ReturnType<typeof render>
  if (kind === "inspect") {
    api.inspect.mockReturnValue(pending.promise)
    view = fresh()
    choose()
  } else if (kind === "load") {
    api.get.mockReturnValue(pending.promise)
    view = render(<PaymentEvidencePage />)
  } else if (kind === "preview") {
    api.preview.mockReturnValue(pending.promise)
    view = await inspected()
    completeContext()
    submit()
  } else {
    api.get.mockResolvedValue(preview([row("new")]))
    api.confirm.mockReturnValue(pending.promise)
    view = render(<PaymentEvidencePage />)
    fireEvent.click(
      await screen.findByRole("button", { name: "Record selected evidence" }),
    )
  }
  view.unmount()
  const location = window.location.href
  await act(async () =>
    outcome.endsWith("error")
      ? pending.reject(new Error("late"))
      : pending.resolve(
          kind === "inspect" ? inspection : preview([row("new")], "confirmed"),
        ),
  )
  expect(window.location.href).toBe(location)
  expect(screen.queryByRole("alert")).toBeNull()
})
