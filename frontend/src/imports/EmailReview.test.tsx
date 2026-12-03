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
import EmailIntakePage from "./EmailIntakePage.tsx"
import * as api from "../api/emailIntake.ts"
import {
  IMPORT_FIELDS,
  FIELD_LABELS,
  type ImportBatch,
} from "../api/imports.ts"
import { deferred } from "../test/fixtures.ts"

vi.mock("../api/emailIntake.ts", async (original) => ({
  ...(await original<typeof api>()),
  listEmails: vi.fn(),
  intakeConfiguration: vi.fn(),
  getEmail: vi.fn(),
  emailDownload: vi.fn(),
  previewEmail: vi.fn(),
  sendMockEmail: vi.fn(),
  sendSmtpSample: vi.fn(),
  emailUrl: (id?: string) => (id ? `#email-${id}` : "#inbox"),
  emailPreviewUrl: (id: string, batch: string) => `#preview-${id}-${batch}`,
}))
vi.mock("./ExtractionReview.tsx", () => ({
  default: ({ id }: { id: string }) => <p>Extraction for {id}</p>,
}))
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
  }) => (
    <textarea
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))
const email = (changes: Partial<api.EmailSource> = {}): api.EmailSource => ({
  id: "mail-1",
  received_at: "2026-11-13T00:00:00Z",
  recipient: "synthetic@example.test",
  sender: "sender@example.test",
  subject: "Synthetic request",
  message_id: "external-1",
  size_bytes: 100,
  sha256: "abc",
  issues: [],
  status: "review_required",
  parts: [
    {
      id: "csv-1",
      position: 0,
      filename: "request.csv",
      media_type: "text/csv",
      size_bytes: 30,
      review_kind: "csv",
      text: "subject,hours",
      issues: ["Check the source date"],
    },
  ],
  previews: [],
  ...changes,
})
const batch = { id: "batch-1" } as ImportBatch
beforeEach(() => {
  vi.resetAllMocks()
  window.history.replaceState(
    null,
    "",
    "/?view=imports&source=email&email=mail-1",
  )
  vi.mocked(api.listEmails).mockResolvedValue([])
  vi.mocked(api.intakeConfiguration).mockResolvedValue({
    mock_enabled: false,
    receiver_configured: false,
    recipient: null,
  })
  vi.mocked(api.getEmail).mockResolvedValue(email())
  vi.mocked(api.previewEmail).mockResolvedValue(batch)
  vi.mocked(api.emailDownload).mockResolvedValue(
    new Blob(["synthetic content"]),
  )
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: vi.fn(() => "blob:synthetic"),
      revokeObjectURL: vi.fn(),
    }),
  )
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})
async function mount() {
  const view = render(<EmailIntakePage />)
  await screen.findByRole("heading", { name: "Prepare a Case preview" })
  return view
}
const preview = () =>
  fireEvent.submit(
    screen
      .getByRole("button", { name: "Preview email import" })
      .closest("form")!,
  )

test("review displays original provenance, warnings, text and linked confirmed Cases", async () => {
  vi.mocked(api.getEmail).mockResolvedValue(
    email({
      subject: "",
      sender: "",
      status: "has_confirmed_imports",
      issues: ["Unverified sender"],
      previews: [
        {
          import_id: "old",
          part_id: null,
          source_kind: "reviewed",
          review_note: "**Checked** against original",
          status: "confirmed",
          created_at: "2026-11-12T00:00:00Z",
          case_ids: [12, 13],
        },
        {
          import_id: "new",
          part_id: "csv-1",
          source_kind: "csv",
          review_note: null,
          status: "preview",
          created_at: "2026-11-13T00:00:00Z",
          case_ids: [],
        },
      ],
    }),
  )
  await mount()
  for (const text of [
    "(No subject)",
    "Not supplied",
    "Linked import confirmed",
    "Unverified sender",
    "Check the source date",
    "subject,hours",
  ])
    expect(screen.getByText(text)).toBeTruthy()
  expect(screen.getByRole("link", { name: "#12" }).getAttribute("href")).toBe(
    "/cases/12",
  )
  expect(
    screen
      .getByRole("link", { name: "Open confirmed import" })
      .getAttribute("href"),
  ).toBe("#preview-mail-1-old")
})

test.each([new Error("Read failed"), "unexpected"])(
  "source read failure is visible and retry recovers (%s)",
  async (cause) => {
    vi.mocked(api.getEmail).mockRejectedValueOnce(cause)
    render(<EmailIntakePage />)
    expect(screen.getByText("Loading original email…")).toBeTruthy()
    expect((await screen.findByRole("alert")).textContent).toBe(
      cause instanceof Error
        ? cause.message
        : "The request could not be completed.",
    )
    await userEvent.click(
      screen.getByRole("button", { name: "Refresh email and previews" }),
    )
    expect(
      await screen.findByText("Awaiting review · no Cases created"),
    ).toBeTruthy()
  },
)

test("attachment selection is required and success opens the returned preview exactly once", async () => {
  await mount()
  await userEvent.selectOptions(screen.getByLabelText("Source attachment"), "")
  preview()
  expect(screen.getByRole("alert").textContent).toBe(
    "Choose a CSV or XLSX attachment.",
  )
  expect(api.previewEmail).not.toHaveBeenCalled()
  await userEvent.selectOptions(
    screen.getByLabelText("Source attachment"),
    "csv-1",
  )
  const pending = deferred<ImportBatch>()
  vi.mocked(api.previewEmail).mockReturnValueOnce(pending.promise)
  preview()
  fireEvent.submit(
    screen.getByRole("button", { name: "Preparing preview…" }).closest("form")!,
  )
  expect(api.previewEmail).toHaveBeenCalledExactlyOnceWith("mail-1", {
    part_id: "csv-1",
  })
  await act(async () => pending.resolve(batch))
  expect(window.location.hash).toBe("#preview-mail-1-batch-1")
})

test("manually reviewed fields escape CSV quotes and preserve empty fields with a required review note", async () => {
  await mount()
  await userEvent.selectOptions(
    screen.getByLabelText("Review method"),
    "fields",
  )
  preview()
  expect(screen.getByRole("alert").textContent).toBe(
    "Explain the reviewed fields or corrections.",
  )
  const values: Record<string, string> = {
    subject: 'Invoice "A", Friday',
    description: "First line\nSecond line",
    approved_hours: "10.00",
  }
  for (const [field, value] of Object.entries(values))
    fireEvent.change(
      screen.getByLabelText(
        FIELD_LABELS[(field as typeof IMPORT_FIELDS[number])],
      ),
      { target: { value } },
    )
  fireEvent.change(screen.getByLabelText("Review and correction note"), {
    target: { value: "  Checked source  " },
  })
  await userEvent.selectOptions(screen.getByLabelText("Source attachment"), "")
  preview()
  await waitFor(() => expect(api.previewEmail).toHaveBeenCalledOnce())
  const input = vi.mocked(api.previewEmail).mock.calls[0][1]
  expect(input.part_id).toBeUndefined()
  expect(input.review_note).toBe("Checked source")
  expect(input.reviewed_csv).toContain('"Invoice ""A"", Friday"')
  expect(input.reviewed_csv).toContain('"First line\nSecond line"')
  expect(input.reviewed_csv?.split("\n")[0]).toContain('"Title"')
})

test("an uncertain CSV preview preserves reviewed text and requires an explicit status refresh", async () => {
  vi.mocked(api.previewEmail).mockRejectedValueOnce(new Error("Response lost"))
  await mount()
  await userEvent.selectOptions(screen.getByLabelText("Review method"), "csv")
  fireEvent.change(screen.getByLabelText("Reviewed CSV"), {
    target: { value: "Subject\nReviewed request\n" },
  })
  fireEvent.change(screen.getByLabelText("Review and correction note"), {
    target: { value: "Reviewed source" },
  })
  preview()
  await screen.findByText("Response lost")
  expect(
    screen
      .getByRole("button", { name: "Preview email import" })
      .matches(":disabled"),
  ).toBe(true)
  preview()
  expect(api.previewEmail).toHaveBeenCalledTimes(1)
  await userEvent.click(
    screen.getByRole("button", { name: "Refresh email and previews" }),
  )
  await screen.findByText("No previews yet.")
  expect(
    (screen.getByLabelText("Reviewed CSV") as HTMLTextAreaElement).value,
  ).toBe("Subject\nReviewed request\n")
  preview()
  await waitFor(() => expect(api.previewEmail).toHaveBeenCalledTimes(2))
  expect(vi.mocked(api.previewEmail).mock.calls[1][1]).toEqual({
    part_id: "csv-1",
    reviewed_csv: "Subject\nReviewed request\n",
    review_note: "Reviewed source",
  })
})

test("download retains original names and revokes temporary object URLs", async () => {
  await mount()
  vi.useFakeTimers()
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Download original email" }),
    ),
  )
  const attachment = screen.getByRole("button", {
    name: "Download request.csv",
    hidden: true,
  })
  await act(async () => fireEvent.click(attachment))
  expect(api.emailDownload).toHaveBeenCalledWith(
    "mail-1",
    undefined,
    expect.any(AbortSignal),
  )
  expect(api.emailDownload).toHaveBeenCalledWith(
    "mail-1",
    "csv-1",
    expect.any(AbortSignal),
  )
  const anchors = vi.mocked(HTMLAnchorElement.prototype.click).mock
    .instances as HTMLAnchorElement[]
  expect(anchors.map((anchor) => anchor.download)).toEqual([
    "original.eml",
    "request.csv",
  ])
  await act(async () => vi.advanceTimersByTime(1000))
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
})

test("download failures are actionable", async () => {
  vi.mocked(api.emailDownload).mockRejectedValueOnce(
    new Error("Download unavailable"),
  )
  await mount()
  await userEvent.click(
    screen.getByRole("button", { name: "Download original email" }),
  )
  expect(await screen.findByText("Download unavailable")).toBeTruthy()
})

test.each(["read", "download", "preview"] as const)(
  "unmount aborts reads and ignores a late %s response",
  async (operation) => {
    if (operation === "read") {
      const pending = deferred<api.EmailSource>()
      vi.mocked(api.getEmail).mockReturnValueOnce(pending.promise)
      const view = render(<EmailIntakePage />)
      const signal = vi.mocked(api.getEmail).mock.calls[0][1]!
      view.unmount()
      await act(async () => pending.resolve(email()))
      expect(signal.aborted).toBe(true)
    } else {
      const view = await mount()
      if (operation === "download") {
        const pending = deferred<Blob>()
        vi.mocked(api.emailDownload).mockReturnValueOnce(pending.promise)
        fireEvent.click(
          screen.getByRole("button", { name: "Download original email" }),
        )
        view.unmount()
        await act(async () => pending.resolve(new Blob(["test"])))
        expect(URL.createObjectURL).not.toHaveBeenCalled()
      } else {
        const pending = deferred<ImportBatch>()
        vi.mocked(api.previewEmail).mockReturnValueOnce(pending.promise)
        preview()
        view.unmount()
        await act(async () => pending.resolve(batch))
        expect(window.location.hash).toBe("")
      }
    }
  },
)

test("inbox paginates 25 emails, retains no-subject fallbacks and exposes read failures with retry", async () => {
  window.history.replaceState(null, "", "/?view=imports&source=email")
  vi.mocked(api.listEmails)
    .mockResolvedValueOnce(
      Array.from({ length: 25 }, (_, i) =>
        email({ id: String(i), subject: "", sender: "" }),
      ),
    )
    .mockRejectedValueOnce(new Error("Inbox unavailable"))
    .mockResolvedValueOnce([email()])
  render(<EmailIntakePage />)
  await screen.findByText("Page 1")
  expect(screen.getAllByText("(No subject)")).toHaveLength(25)
  expect(screen.getAllByText("Sender not supplied")).toHaveLength(25)
  await userEvent.click(screen.getByRole("button", { name: "Next" }))
  await screen.findByText("Inbox unavailable")
  await userEvent.click(
    screen.getByRole("button", { name: "Refresh email inbox" }),
  )
  await screen.findByText("Page 2")
  expect(api.listEmails).toHaveBeenLastCalledWith(25, expect.any(AbortSignal))
  expect(
    screen.getByRole("button", { name: "Next" }).matches(":disabled"),
  ).toBe(true)
  await userEvent.click(screen.getByRole("button", { name: "Previous" }))
  await waitFor(() =>
    expect(api.listEmails).toHaveBeenLastCalledWith(0, expect.any(AbortSignal)),
  )
})

test("mock delivery reuses the idempotency key after uncertainty and never resends while pending", async () => {
  window.history.replaceState(null, "", "/?view=imports&source=email")
  vi.mocked(api.intakeConfiguration).mockResolvedValue({
    mock_enabled: true,
    receiver_configured: false,
    recipient: null,
  })
  vi.mocked(api.sendMockEmail).mockRejectedValueOnce(new Error("Receipt lost"))
  render(<EmailIntakePage />)
  fireEvent.click(
    await screen.findByRole("button", { name: "Send sample email" }),
  )
  await screen.findByText(/Retry uses the same delivery ID/)
  const deliveryId = vi.mocked(api.sendMockEmail).mock.calls[0][0]
  expect(deliveryId).toMatch(/^[a-f0-9-]{36}$/)
  const pending = deferred<{ message_id: string; duplicate: boolean }>()
  vi.mocked(api.sendMockEmail).mockReturnValueOnce(pending.promise)
  const send = screen.getByRole("button", { name: "Send sample email" })
  fireEvent.click(send)
  fireEvent.click(send)
  expect(api.sendMockEmail).toHaveBeenCalledTimes(2)
  expect(api.sendMockEmail).toHaveBeenLastCalledWith(deliveryId)
  await act(async () =>
    pending.resolve({ message_id: "saved", duplicate: true }),
  )
  expect(window.location.hash).toBe("#email-saved")
})

test("SMTP refresh occurs after acceptance and is cancelled by unmount", async () => {
  window.history.replaceState(null, "", "/?view=imports&source=email")
  vi.mocked(api.intakeConfiguration).mockResolvedValue({
    mock_enabled: false,
    receiver_configured: true,
    recipient: "synthetic@example.test",
    smtp_mailbox_enabled: true,
  })
  vi.mocked(api.sendSmtpSample).mockResolvedValue({
    sent: 1,
    kind: "text",
    recipient: "synthetic@example.test",
  })
  const view = render(<EmailIntakePage />)
  await screen.findByRole("button", { name: "Send via SMTP" })
  vi.useFakeTimers()
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Send via SMTP" })),
  )
  expect(screen.getByText(/^1 test email accepted by SMTP/)).toBeTruthy()
  await act(async () => vi.advanceTimersByTime(2500))
  expect(api.listEmails).toHaveBeenCalledTimes(2)
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Send via SMTP" })),
  )
  view.unmount()
  await act(async () => vi.advanceTimersByTime(2500))
  expect(api.listEmails).toHaveBeenCalledTimes(2)
})
