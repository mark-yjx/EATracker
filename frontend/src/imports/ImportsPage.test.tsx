// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import ImportsPage from "./ImportsPage.tsx"
import {
  previewImport,
  getImport,
  confirmImport,
  type ImportBatch,
  type ImportRow,
} from "../api/imports.ts"
import { ApiError, NetworkError } from "../api/http.ts"
import { saveSelection } from "./selectionStore.ts"

vi.mock("../api/imports.ts", async (original) => ({
  ...(await original<typeof import("../api/imports.ts")>()),
  previewImport: vi.fn(),
  getImport: vi.fn(),
  confirmImport: vi.fn(),
}))
vi.mock("./EmailIntakePage.tsx", () => ({
  default: () => <h2>Email intake route</h2>,
}))
vi.mock("./PaymentEvidencePage.tsx", () => ({
  default: () => <h2>Payment evidence route</h2>,
}))
vi.mock("./FileComparisonPage.tsx", () => ({
  default: () => <h2>File comparison route</h2>,
}))

const row = (id: string, values: Partial<ImportRow> = {}): ImportRow => ({
  row_id: id,
  row_number: Number(id.slice(1)),
  location: `Row ${id.slice(1)}`,
  cell_refs: {},
  payment_reference: `Req.${id}`,
  status: "ready",
  selectable: true,
  selected_by_default: true,
  conflict_group_id: null,
  original: { subject: "Synthetic request" },
  values: { subject: "Synthetic request" },
  normalizations: [],
  errors: {},
  matches: null,
  case_id: null,
  ...values,
})
const batch = (
  rows: ImportRow[] = [row("r1")],
  values: Partial<ImportBatch> = {},
): ImportBatch => ({
  id: "batch-1",
  status: "previewed",
  file_name: "requests.csv",
  file_format: "csv",
  preview_version: 3,
  row_count: rows.length,
  counts: {
    ready: rows.length,
    choice_required: 0,
    duplicate: 0,
    conflict: 0,
    invalid: 0,
  },
  conflict_groups: [],
  rows,
  created_at: "2026-11-13T00:00:00Z",
  expires_at: "2026-11-15T00:00:00Z",
  confirmed_at: null,
  confirmed_by_user_id: null,
  result: null,
  ...values,
})
const error = (status: number, code: string, fields = {}) =>
  new ApiError(status, code, "Synthetic import error", fields, undefined, {})
const file = () =>
  new File(
    ["Payment Reference,Title\nReq.1,Synthetic request"],
    "requests.csv",
    { type: "text/csv" },
  )
function pending<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/?view=imports")
  Element.prototype.scrollIntoView = vi.fn()
  vi.mocked(previewImport).mockResolvedValue(batch())
  vi.mocked(getImport).mockResolvedValue(batch())
  vi.mocked(confirmImport).mockResolvedValue(
    batch([row("r1", { case_id: 12 })], {
      status: "confirmed",
      confirmed_at: "2026-11-13T01:00:00Z",
    }),
  )
})
afterEach(cleanup)
async function preview() {
  fireEvent.change(screen.getByLabelText("Import file"), {
    target: { files: [file()] },
  })
  await userEvent.click(screen.getByRole("button", { name: "Preview file" }))
  await screen.findByRole("heading", { name: "2. Review requests.csv" })
}
async function confirm(name = "Create 1 case") {
  await userEvent.click(
    screen.getByRole("button", { name: "Review and confirm" }),
  )
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name }),
  )
}

test.each([
  ["compare", "File comparison route"],
  ["payments", "Payment evidence route"],
  ["email", "Email intake route"],
])("source %s opens the matching task", (source, heading) => {
  window.history.replaceState(null, "", `/?view=imports&source=${source}`)
  render(<ImportsPage />)
  expect(screen.getByRole("heading", { name: heading })).toBeTruthy()
  expect(getImport).not.toHaveBeenCalled()
})

test("upload validates type, empty file, multi-file drop, removal and the template guide", async () => {
  render(<ImportsPage />)
  const input = screen.getByLabelText("Import file")
  expect(
    screen.getByRole("button", { name: "Preview file" }).matches(":disabled"),
  ).toBe(true)
  fireEvent.change(input, { target: { files: [new File([], "empty.csv")] } })
  expect(screen.getByRole("alert").textContent).toContain("The file is empty.")
  fireEvent.change(input, {
    target: { files: [new File(["data"], "unsupported.pdf")] },
  })
  expect(screen.getByRole("alert").textContent).toContain(
    "Choose a .csv or .xlsx file.",
  )
  const drop = document.querySelector(".import-dropzone")!
  fireEvent.dragOver(drop, {
    dataTransfer: { types: ["Files"], dropEffect: "" },
  })
  expect(drop.classList.contains("is-dragging")).toBe(true)
  fireEvent.dragLeave(drop, { relatedTarget: document.body })
  expect(drop.classList.contains("is-dragging")).toBe(false)
  fireEvent.drop(drop, { dataTransfer: { files: [file(), file()] } })
  expect(screen.getByRole("alert").textContent).toContain(
    "Choose one CSV or Excel file at a time.",
  )
  fireEvent.drop(drop, { dataTransfer: { files: [file()] } })
  expect(screen.getByText("requests.csv")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Remove file" }))
  expect(screen.queryByText("requests.csv")).toBeNull()
  fireEvent.change(input, { target: { files: [] } })
  await userEvent.click(
    screen.getByRole("button", { name: "Templates & guide" }),
  )
  const guide = screen.getByRole("dialog", { name: "Templates & guide" })
  expect(within(guide).getAllByRole("link").length).toBeGreaterThan(0)
  await userEvent.click(
    within(guide).getByRole("tab", { name: "Fields & instructions" }),
  )
  expect(
    within(guide).getByRole("table", { name: "Fields in the template" }),
  ).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Close Templates & guide" }),
  )
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(previewImport).not.toHaveBeenCalled()
})

test("preview is read-only and only confirmation creates cases, then another import clears the selection", async () => {
  window.history.replaceState(null, "", "/?view=imports&email=message-1")
  render(<ImportsPage />)
  await preview()
  expect(previewImport).toHaveBeenCalledOnce()
  expect(confirmImport).not.toHaveBeenCalled()
  expect(window.location.search).toContain("email=message-1")
  await userEvent.click(
    screen.getByRole("button", { name: "Review and confirm" }),
  )
  await userEvent.click(screen.getByRole("button", { name: "Go back" }))
  expect(confirmImport).not.toHaveBeenCalled()
  await confirm()
  expect(
    await screen.findByRole("heading", { name: "1 case created" }),
  ).toBeTruthy()
  expect(confirmImport).toHaveBeenCalledExactlyOnceWith("batch-1", {
    preview_version: 3,
    excluded_row_ids: [],
    group_choices: [],
  })
  expect(
    screen.getByRole("link", { name: "Open Case" }).getAttribute("href"),
  ).toBe("/cases/12")
  await userEvent.click(
    screen.getByRole("button", { name: "Import another file" }),
  )
  expect(
    screen.getByRole("heading", { name: "Choose your case file" }),
  ).toBeTruthy()
  expect(window.location.search).toBe("?view=imports")
})

test("preview shows all row problems, source locations, possible duplicates and conflicting choices", async () => {
  const rows = [
    row("r1", {
      values: {
        subject: "Clean title",
        description: "Reviewed request",
        ps_code: "00123",
      },
      original: { subject: "  Clean title  ", ps_code: "x".repeat(150) },
      cell_refs: { subject: "Cases!B2" },
      normalizations: [{ field: "subject", reason: "Trimmed spaces." }],
      possible_duplicate: { case_id: 99, payment_id: "AEA-99" },
    }),
    row("r2", {
      status: "duplicate",
      selectable: false,
      matches: { case_id: 13, payment_id: "AEA-13" },
    }),
    row("r3", {
      status: "conflict",
      selectable: false,
      matches: { case_id: 14 },
    }),
    row("r4", {
      status: "invalid",
      selectable: false,
      payment_reference: null,
      values: {},
      errors: { subject: "Required", row: "Bad width" },
      cell_refs: { subject: "B5" },
    }),
    row("r5", {
      status: "duplicate",
      selectable: false,
      matches: { row_number: 2 },
    }),
    row("r6", {
      status: "choice_required",
      selected_by_default: false,
      conflict_group_id: "g1",
      values: { subject: "One alternative" },
    }),
    row("r7", {
      status: "choice_required",
      selected_by_default: false,
      conflict_group_id: "g1",
      values: { subject: "Other alternative" },
    }),
  ]
  vi.mocked(previewImport).mockResolvedValue(
    batch(rows, {
      conflict_groups: [
        {
          group_id: "g1",
          payment_reference: "Req.group",
          row_ids: ["r6", "r7"],
          row_numbers: [6, 7],
        },
      ],
    }),
  )
  render(<ImportsPage />)
  await preview()
  expect(
    screen
      .getByRole("button", { name: "Review and confirm" })
      .matches(":disabled"),
  ).toBe(true)
  expect(screen.getByRole("note").textContent).toContain(
    "Possible duplicate: Case AEA-99",
  )
  expect(
    screen.getByRole("list", { name: "Problems to correct" }).textContent,
  ).toContain("Title (B5): Required")
  expect(
    screen.getByText(/Same Payment Reference and values as row 2/),
  ).toBeTruthy()
  expect(
    screen
      .getAllByRole("list", { name: "Changed automatically" })
      .map((item) => item.textContent)
      .join(" "),
  ).toContain("Trimmed spaces.")
  await userEvent.click(screen.getByRole("radio", { name: "Row 6" }))
  expect(
    screen
      .getByRole("button", { name: "Review and confirm" })
      .matches(":disabled"),
  ).toBe(false)
  await userEvent.click(
    screen.getByRole("radio", { name: /Leave out all rows/ }),
  )
  await userEvent.click(
    screen.getByRole("checkbox", { name: /^Create a Case from Row 1/ }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Review and confirm" }),
  )
  expect(
    screen.getByRole("dialog", { name: "Finish without creating cases?" }),
  ).toBeTruthy()
})

test("a zero-case result explains every excluded or rejected row", async () => {
  const rows = [
    row("r1"),
    row("r2", { status: "duplicate" }),
    row("r3", { status: "conflict" }),
    row("r4", { status: "invalid" }),
  ]
  vi.mocked(confirmImport).mockResolvedValue(
    batch(rows, { status: "confirmed" }),
  )
  render(<ImportsPage />)
  await preview()
  await userEvent.click(screen.getByRole("checkbox"))
  await confirm("Finish import")
  expect(
    await screen.findByRole("heading", {
      name: "Import finished: no cases were created",
    }),
  ).toBeTruthy()
  for (const label of [
    "Left out by you",
    "Skipped: duplicate",
    "Not imported: conflict",
    "Not imported: invalid",
  ])
    expect(
      screen.getByText(label, { selector: ".import-row-state .badge" }),
    ).toBeTruthy()
})

test("reload retains valid saved choices and shows expiry without enabling confirmation", async () => {
  window.history.replaceState(
    null,
    "",
    "/?view=imports&batch=batch-1&source=email",
  )
  const expired = batch([row("r1")], { status: "expired" })
  vi.mocked(getImport).mockResolvedValue(expired)
  saveSelection("batch-1", { excluded: ["r1"], choices: {} })
  render(<ImportsPage />)
  await screen.findByText("This preview has expired.", { selector: "strong" })
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false)
  expect(
    screen
      .getByRole("button", { name: "Review and confirm" })
      .matches(":disabled"),
  ).toBe(true)
  await userEvent.click(
    screen.getByRole("button", { name: "Choose the file again" }),
  )
  expect(
    screen.getByRole("heading", { name: "Choose your case file" }),
  ).toBeTruthy()
})

test("missing batch clears the URL and upload validation reports named source errors", async () => {
  window.history.replaceState(null, "", "/?view=imports&batch=missing")
  vi.mocked(getImport).mockRejectedValueOnce(error(404, "NOT_FOUND"))
  vi.mocked(previewImport).mockRejectedValueOnce(
    error(422, "IMPORT_FILE_INVALID", { "columns.Title": "Missing header" }),
  )
  render(<ImportsPage />)
  await screen.findByText("This import could not be found.")
  expect(window.location.search).toBe("?view=imports")
  fireEvent.change(screen.getByLabelText("Import file"), {
    target: { files: [file()] },
  })
  await userEvent.click(screen.getByRole("button", { name: "Preview file" }))
  await screen.findByText('Column "Title"')
  expect(document.querySelector(".import-problem")?.textContent).toContain(
    "Missing header",
  )
})

test.each([new NetworkError(), error(500, "INTERNAL_ERROR")])(
  "uncertain confirmation %s performs no automatic retry and checks the saved result",
  async (cause) => {
    vi.mocked(confirmImport).mockRejectedValueOnce(cause)
    vi.mocked(getImport).mockResolvedValueOnce(
      batch([row("r1", { case_id: 12 })], { status: "confirmed" }),
    )
    render(<ImportsPage />)
    await preview()
    await confirm()
    await screen.findByText("We could not tell whether the cases were created.")
    expect(confirmImport).toHaveBeenCalledOnce()
    await userEvent.click(
      screen.getByRole("button", { name: "Check this import" }),
    )
    expect(
      await screen.findByRole("heading", { name: "1 case created" }),
    ).toBeTruthy()
    expect(confirmImport).toHaveBeenCalledOnce()
  },
)

test.each([
  ["IMPORT_PREVIEW_STALE", "This preview is out of date."],
  [
    "IMPORT_CHOICE_REQUIRED",
    "Decide every group of rows with the same reference first.",
  ],
])(
  "confirmation conflict %s leaves an actionable preview",
  async (code, text) => {
    vi.mocked(confirmImport).mockRejectedValueOnce(error(409, code))
    render(<ImportsPage />)
    await preview()
    await confirm()
    expect(await screen.findByText(text, { selector: "strong" })).toBeTruthy()
    expect(screen.queryByRole("dialog")).toBeNull()
    if (code === "IMPORT_PREVIEW_STALE") {
      expect(
        screen
          .getByRole("button", { name: "Review and confirm" })
          .matches(":disabled"),
      ).toBe(true)
      await userEvent.click(
        screen.getByRole("button", { name: "Preview the file again" }),
      )
      expect(
        screen.getByRole("heading", { name: "Choose your case file" }),
      ).toBeTruthy()
    }
  },
)

test("a batch confirmed elsewhere reloads its actual result, while ordinary errors retain the preview", async () => {
  vi.mocked(confirmImport)
    .mockRejectedValueOnce(error(422, "VALIDATION_ERROR"))
    .mockRejectedValueOnce(error(409, "IMPORT_ALREADY_CONFIRMED"))
  vi.mocked(getImport).mockResolvedValueOnce(
    batch([row("r1", { case_id: 14 })], { status: "confirmed" }),
  )
  render(<ImportsPage />)
  await preview()
  await confirm()
  expect(await screen.findByText("Synthetic import error")).toBeTruthy()
  await confirm()
  expect(await screen.findByRole("link", { name: "Open Case" })).toHaveProperty(
    "pathname",
    "/cases/14",
  )
})

test.each(["load", "preview", "confirm"] as const)(
  "%s response after unmount does not change the next page URL",
  async (operation) => {
    const request = pending<ImportBatch>()
    if (operation === "load") {
      window.history.replaceState(null, "", "/?view=imports&batch=batch-1")
      vi.mocked(getImport).mockReturnValueOnce(request.promise)
    } else if (operation === "preview")
      vi.mocked(previewImport).mockReturnValueOnce(request.promise)
    else vi.mocked(confirmImport).mockReturnValueOnce(request.promise)
    const view = render(<ImportsPage />)
    if (operation === "preview") {
      fireEvent.change(screen.getByLabelText("Import file"), {
        target: { files: [file()] },
      })
      await userEvent.click(
        screen.getByRole("button", { name: "Preview file" }),
      )
    } else if (operation === "confirm") {
      await preview()
      await confirm()
    }
    view.unmount()
    window.history.replaceState(null, "", "/?view=workspace")
    await act(async () => request.resolve(batch()))
    expect(window.location.search).toBe("?view=workspace")
  },
)

test("the header guide remains available after preview and incomplete match metadata makes no identity claim", async () => {
  vi.mocked(previewImport).mockResolvedValue(
    batch([row("r1", { matches: {} })]),
  )
  render(<ImportsPage />)
  await preview()
  await userEvent.click(
    screen.getByRole("button", { name: "Templates & guide" }),
  )
  expect(screen.getByRole("dialog", { name: "Templates & guide" })).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Close Templates & guide" }),
  )
  expect(screen.queryByText(/already uses this Payment Reference/)).toBeNull()
})

test("closing the import confirmation preserves the reviewed preview without sending a write", async () => {
  render(<ImportsPage />)
  await preview()
  await userEvent.click(
    screen.getByRole("button", { name: "Review and confirm" }),
  )
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true, bubbles: true }),
  )
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(
    screen.getByRole("heading", { name: "2. Review requests.csv" }),
  ).toBeTruthy()
  expect(confirmImport).not.toHaveBeenCalled()
})
