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
import type { Extraction } from "../api/emailIntake.ts"

const api = vi.hoisted(() => ({
  get: vi.fn(),
  preview: vi.fn(),
  payment: vi.fn(),
}))
vi.mock("../api/emailIntake.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/emailIntake.ts")>()),
  getExtraction: api.get,
  previewCandidates: api.preview,
}))
vi.mock("../api/paymentIntake.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/paymentIntake.ts")>()),
  previewPaymentEmail: api.payment,
}))
import ExtractionReview from "./ExtractionReview.tsx"
import { deferred } from "../test/fixtures.ts"
const navigate = vi.fn()
beforeEach(() => {
  vi.resetAllMocks()
  const original = window
  vi.stubGlobal(
    "window",
    new Proxy(original, {
      get(target, property) {
        if (property === "location")
          return { ...original.location, assign: navigate }
        const value = Reflect.get(target, property, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    }),
  )
})

const source = {
  part_id: "p",
  filename: "request.eml",
  page: null,
  row: null,
  line: 3,
  cell: null,
  snippet: "Title: Tutor pay",
}
const extraction = (candidates: Extraction["candidates"]): Extraction => ({
  message_id: "m1",
  source_sha256: "a".repeat(64),
  extraction_version: "v1",
  status: "review_required",
  candidates,
  issues: [],
})
const request = {
  id: "c1",
  part_id: "p",
  classification: "expected_request" as const,
  classification_reason: "Labelled as a payment request",
  fields: {
    subject: [
      {
        raw: "Tutor pay",
        suggested: "Tutor pay",
        alternatives: [],
        source,
        issues: [],
      },
    ],
  },
  issues: [],
  match_status: "no_match" as const,
  matches: [],
  proposed_case_values: { subject: "Tutor pay" },
}
afterEach(cleanup)

test("a request is previewed only after it is confirmed and explained, with the reviewed values", async () => {
  api.get.mockResolvedValue(extraction([request]))
  api.preview.mockRejectedValue(new Error("stop here"))
  render(<ExtractionReview id="m1" />)
  const button = await screen.findByRole("button", {
    name: "Preview as Case import",
  })
  expect(
    screen.getByText("Confirm that this is an expected payment request."),
  ).toBeTruthy()
  fireEvent.click(button)
  expect(api.preview).not.toHaveBeenCalled()
  fireEvent.click(
    screen.getByRole("checkbox", { name: /expected payment request/ }),
  )
  fireEvent.change(
    screen.getByLabelText("Classification and correction note", {
      selector: "textarea",
    }),
    { target: { value: "Checked against the email" } },
  )
  fireEvent.click(button)
  await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(1))
  const [, body] = api.preview.mock.calls[0]
  expect(body.rows).toEqual([
    expect.objectContaining({
      candidate_id: "c1",
      classification: "expected_request",
      values: expect.objectContaining({
        subject: "Tutor pay",
        description: null,
      }),
    }),
  ])
  expect(body).toMatchObject({
    source_sha256: "a".repeat(64),
    extraction_version: "v1",
    review_note: "Checked against the email",
  })
  expect(await screen.findByText("stop here")).toBeTruthy()
})

test("supporting material is shown but offers no preview", async () => {
  api.get.mockResolvedValue(
    extraction([
      { ...request, id: "c2", classification: "supporting_evidence" },
    ]),
  )
  render(<ExtractionReview id="m1" />)
  expect(await screen.findByText("Supporting evidence")).toBeTruthy()
  expect(screen.queryByRole("button", { name: /Preview as/ })).toBeNull()
})

test("a failed extraction can be retried", async () => {
  api.get
    .mockRejectedValueOnce(new Error("down"))
    .mockResolvedValueOnce(extraction([]))
  render(<ExtractionReview id="m1" />)
  fireEvent.click(
    await screen.findByRole("button", { name: "Retry extraction" }),
  )
  expect(await screen.findByText(/No candidates were found/)).toBeTruthy()
})

test("reviewed request fields and source ambiguities survive preview and navigate to the saved batch", async () => {
  api.get.mockResolvedValue({
    ...extraction([
      {
        ...request,
        issues: ["Check recipient"],
        matches: [
          {
            case_id: 12,
            payment_id: "PAY-12",
            subject: "Saved request",
            evidence: ["Same ID"],
            conflicts: ["Other recipient"],
          },
        ],
        fields: {
          subject: [
            {
              raw: "First",
              suggested: null,
              alternatives: ["First", "Second"],
              source,
              issues: ["Ambiguous subject"],
            },
          ],
        },
      },
    ]),
    issues: ["Review the extraction"],
  })
  const pending = deferred<{ batch: { id: string } }>()
  api.preview.mockReturnValue(pending.promise)
  render(<ExtractionReview id="m1" />)
  await screen.findByRole("form", { name: "Review c1" })
  expect(
    screen
      .getByRole("link", { name: "PAY-12 · Saved request" })
      .getAttribute("href"),
  ).toBe("/cases/12")
  expect(screen.getByText(/Conflicts: Other recipient/)).toBeTruthy()
  expect(screen.getByText(/No suggestion/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: "Reviewed subject" },
  })
  fireEvent.change(screen.getByLabelText("Description"), {
    target: { value: "Reviewed details" },
  })
  fireEvent.click(screen.getByRole("checkbox"))
  fireEvent.change(
    screen.getByLabelText("Classification and correction note", {
      selector: "textarea",
    }),
    { target: { value: "  Compared with original  " } },
  )
  const form = screen.getByRole("form", { name: "Review c1" })
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(api.preview).toHaveBeenCalledOnce()
  expect(api.preview.mock.calls[0][1]).toMatchObject({
    review_note: "Compared with original",
    rows: [
      {
        values: expect.objectContaining({
          subject: "Reviewed subject",
          description: "Reviewed details",
        }),
      },
    ],
  })
  await act(async () => pending.resolve({ batch: { id: "batch-review" } }))
  expect(navigate).toHaveBeenCalledWith(expect.stringContaining("batch-review"))
})

test("actual payment candidates require source context then use the payment preview endpoint", async () => {
  api.get.mockResolvedValue(
    extraction([
      {
        ...request,
        classification: "actual_payment",
        fields: {
          amount: [
            {
              raw: "100",
              suggested: "100.00",
              alternatives: [],
              source,
              issues: [],
            },
          ],
        },
      },
    ]),
  )
  api.payment.mockResolvedValue({ id: "payment-batch" })
  render(<ExtractionReview id="m1" />)
  await screen.findByText("Actual payment evidence")
  fireEvent.click(
    screen.getByRole("checkbox", { name: "This is actual payment evidence" }),
  )
  fireEvent.change(
    screen.getByLabelText("Classification and correction note", {
      selector: "textarea",
    }),
    { target: { value: "Checked payment source" } },
  )
  fireEvent.submit(screen.getByRole("form"))
  expect(api.payment).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText("Source name"), {
    target: { value: " Payroll " },
  })
  fireEvent.change(screen.getByLabelText("Source context (ledger or export)"), {
    target: { value: " November " },
  })
  fireEvent.submit(screen.getByRole("form"))
  await waitFor(() =>
    expect(navigate).toHaveBeenCalledWith(
      expect.stringContaining("payment-batch"),
    ),
  )
  expect(api.payment).toHaveBeenCalledWith(
    "m1",
    expect.objectContaining({
      source_name: "Payroll",
      source_context: "November",
    }),
    expect.objectContaining({
      rows: [
        {
          candidate_id: "c1",
          values: expect.objectContaining({ amount: "100.00" }),
        },
      ],
    }),
  )
})

test.each([false, true])(
  "stale extraction after unmount is ignored (reject=%s)",
  async (reject) => {
    const pending = deferred<Extraction>()
    api.get.mockReturnValue(pending.promise)
    const view = render(<ExtractionReview id="m1" />)
    const signal = api.get.mock.calls[0][1] as AbortSignal
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (reject) pending.reject(null)
      else pending.resolve(extraction([request]))
    })
    expect(screen.queryByRole("alert")).toBeNull()
  },
)

test("a non-Error extraction failure uses the safe fallback message", async () => {
  api.get.mockRejectedValue(null)
  render(<ExtractionReview id="m1" />)
  await screen.findByText("The request could not be completed.")
})
