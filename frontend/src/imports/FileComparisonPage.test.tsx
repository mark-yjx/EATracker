// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { Profiler } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import FileComparisonPage from "./FileComparisonPage.tsx"
import {
  compareFiles,
  comparisonCsv,
  inspectComparisonFile,
  type FileComparison,
  type FileComparisonInput,
  type FileInspection,
} from "../api/fileComparison.ts"
import { deferred } from "../test/fixtures.ts"

vi.mock("../api/fileComparison.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/fileComparison.ts")>()),
  compareFiles: vi.fn(),
  inspectComparisonFile: vi.fn(),
}))
const scope = vi.hoisted(() => ({ value: "team-a" }))
vi.mock("../reconciliation/useReconciliation.ts", () => ({
  useReviewScope: () => scope.value,
}))
const inspection = (name: string): FileInspection => ({
  file_name: name,
  sha256: "a".repeat(64),
  warnings: [],
  page_text: [],
  tables: [
    {
      name: "CSV",
      headers: ["Payment ID", "Amount"],
      suggested_mapping: { payment_id: 0, amount: 1 },
      rows: [
        { id: "r1", location: "Row 2", cells: ["P-1", "400.00"], issues: [] },
      ],
    },
  ],
})
const result: FileComparison = {
  rows: [],
  expected_count: 1,
  actual_count: 1,
  summary: {
    matched: 0,
    difference: 0,
    needs_review: 0,
    ambiguous: 0,
    missing_actual: 0,
    unexpected_actual: 0,
  },
}
beforeEach(() => {
  vi.resetAllMocks()
  scope.value = "team-a"
  window.history.replaceState({}, "", "/?view=imports&source=compare")
  vi.mocked(inspectComparisonFile).mockImplementation(async (file) =>
    inspection(file.name),
  )
  vi.mocked(compareFiles).mockResolvedValue(result)
  URL.createObjectURL = vi.fn().mockReturnValue("blob:comparison-source")
  URL.revokeObjectURL = vi.fn()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
async function load() {
  for (const side of ["Expected", "Actual"]) {
    const panel = within(screen.getByRole("region", { name: `${side} file` }))
    fireEvent.change(
      panel.getByLabelText(`Choose ${side.toLowerCase()} file`),
      {
        target: {
          files: [new File(["a"], `${side}.csv`, { type: "text/csv" })],
        },
      },
    )
    await panel.findByText(`${side}.csv`)
    await userEvent.click(
      panel.getByRole("checkbox", { name: /I checked all pages/ }),
    )
  }
}

test("requires both reviews; changing mapping clears stale results and review", async () => {
  render(<FileComparisonPage />)
  expect(
    screen
      .getByRole("button", { name: "Compare reviewed files" })
      .matches(":disabled"),
  ).toBe(true)
  await load()
  await userEvent.click(
    screen.getByRole("button", { name: "Compare reviewed files" }),
  )
  await screen.findByRole("button", { name: "Export CSV report" })
  expect(compareFiles).toHaveBeenCalledWith(
    expect.objectContaining({
      expected: [
        expect.objectContaining({
          rows: [
            {
              id: "r1",
              location: "Row 2",
              values: expect.objectContaining({
                payment_id: "P-1",
                amount: "400.00",
              }),
            },
          ],
        }),
      ],
    }),
    expect.any(AbortSignal),
  )
  const expected = within(screen.getByRole("region", { name: "Expected file" }))
  await userEvent.click(expected.getByText(/^Reviewed ·/))
  await userEvent.click(expected.getByText("Row 2 · P-1 · 400.00"))
  fireEvent.change(expected.getByLabelText("Expected Row 2 PS Code"), {
    target: { value: "checked-PS" },
  })
  await userEvent.selectOptions(
    screen.getByLabelText("Expected CSV Amount column"),
    "",
  )
  expect(
    (expected.getByLabelText("Expected Row 2 PS Code") as HTMLInputElement)
      .value,
  ).toBe("checked-PS")
  expect(screen.queryByRole("button", { name: "Export CSV report" })).toBeNull()
  expect(
    screen
      .getByRole("button", { name: "Compare reviewed files" })
      .matches(":disabled"),
  ).toBe(true)
})

test("every added source must be reviewed and removal invalidates the old comparison", async () => {
  render(<FileComparisonPage />)
  await load()
  await userEvent.click(
    screen.getByRole("button", { name: "Add another expected file" }),
  )
  expect(
    screen
      .getByRole("button", { name: "Compare reviewed files" })
      .matches(":disabled"),
  ).toBe(true)
  vi.mocked(inspectComparisonFile).mockResolvedValueOnce({
    ...inspection("second.csv"),
    sha256: "b".repeat(64),
  })
  const second = within(screen.getByRole("region", { name: "Expected file 2" }))
  fireEvent.change(second.getByLabelText("Choose expected file"), {
    target: { files: [new File(["b"], "second.csv")] },
  })
  await second.findByText("second.csv")
  expect(
    screen
      .getByRole("button", { name: "Compare reviewed files" })
      .matches(":disabled"),
  ).toBe(true)
  await userEvent.click(
    second.getByRole("checkbox", { name: /I checked all pages/ }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Compare reviewed files" }),
  )
  await screen.findByRole("button", { name: "Export CSV report" })
  expect(compareFiles).toHaveBeenCalledWith(
    expect.objectContaining({
      expected: [
        expect.objectContaining({ file_name: "Expected.csv" }),
        expect.objectContaining({ file_name: "second.csv" }),
      ],
    }),
    expect.any(AbortSignal),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Remove expected file 2" }),
  )
  expect(screen.queryByRole("button", { name: "Export CSV report" })).toBeNull()
  expect(screen.queryByText("second.csv")).toBeNull()
})

test("the same uploaded file on one side cannot be counted twice", async () => {
  render(<FileComparisonPage />)
  await load()
  await userEvent.click(
    screen.getByRole("button", { name: "Add another expected file" }),
  )
  const second = within(screen.getByRole("region", { name: "Expected file 2" }))
  fireEvent.change(second.getByLabelText("Choose expected file"), {
    target: { files: [new File(["a"], "duplicate.csv")] },
  })
  await second.findByText("duplicate.csv")
  await userEvent.click(
    second.getByRole("checkbox", { name: /I checked all pages/ }),
  )
  expect(screen.getByRole("alert").textContent).toContain("same source file")
  expect(
    screen
      .getByRole("button", { name: "Compare reviewed files" })
      .matches(":disabled"),
  ).toBe(true)
})

test("excluding a row requires a reason and cannot compare an empty file", async () => {
  render(<FileComparisonPage />)
  await load()
  const expected = within(screen.getByRole("region", { name: "Expected file" }))
  await userEvent.click(expected.getByText(/^Reviewed ·/))
  await userEvent.click(expected.getByText("Row 2 · P-1 · 400.00"))
  await userEvent.click(
    expected.getByRole("checkbox", { name: "Exclude this row" }),
  )
  expect(
    expected
      .getByRole("checkbox", { name: /I checked all pages/ })
      .matches(":disabled"),
  ).toBe(true)
  expect(expected.getByRole("alert").textContent).toContain("reason")
})

test("late upload responses do not survive account/team changes", async () => {
  const pending = deferred<FileInspection>()
  vi.mocked(inspectComparisonFile).mockReturnValue(pending.promise)
  const rendered = render(<FileComparisonPage />)
  fireEvent.change(screen.getByLabelText("Choose expected file"), {
    target: { files: [new File(["a"], "private-team-a.csv")] },
  })
  scope.value = "team-b"
  rendered.rerender(<FileComparisonPage />)
  await act(async () => pending.resolve(inspection("private-team-a.csv")))
  expect(screen.queryByText("private-team-a.csv")).toBeNull()
  expect(
    screen
      .getByRole("button", { name: "Compare reviewed files" })
      .matches(":disabled"),
  ).toBe(true)
})

test("CSV export preserves source locations and neutralises formula-like values", () => {
  const input: FileComparisonInput = {
    expected: {
      file_name: '=HYPERLINK("bad")',
      sha256: "a".repeat(64),
      reviewed: true,
      rows: [
        {
          id: "e",
          location: "Page 1, line 2",
          values: { name: "\t=SUM(1,1)" },
        },
      ],
    },
    actual: {
      file_name: "actual.csv",
      sha256: "b".repeat(64),
      reviewed: true,
      rows: [],
    },
    match_fields: [],
    manual_groups: [],
  }
  const csv = comparisonCsv(
    {
      ...result,
      rows: [
        {
          id: "1",
          status: "missing_actual",
          expected_ids: ["e"],
          actual_ids: [],
          expected_amount: null,
          actual_amount: null,
          difference: null,
          currency: null,
          reasons: ["Missing"],
          method: "unpaired",
          reason: "",
          fields: {},
        },
      ],
    },
    input,
  )
  expect(csv).toContain('"\'=HYPERLINK(""bad"")"')
  expect(csv).toContain('"\'\t=SUM(1,1)"')
  expect(csv).toContain("Page 1, line 2")
})

test("multi-file CSV links each repeated row number to its own source", () => {
  const file = (name: string) => ({
    file_name: name,
    sha256: "a".repeat(64),
    reviewed: true as const,
    rows: [{ id: "r1", location: "Row 2", values: { amount: "10.00" } }],
  })
  const input: FileComparisonInput = {
    expected: [file("first.csv"), file("second.csv")],
    actual: [file("payroll.csv")],
    match_fields: [],
    manual_groups: [],
  }
  const csv = comparisonCsv(
    {
      ...result,
      rows: [
        {
          id: "1",
          status: "needs_review",
          expected_ids: ["f0:r1", "f1:r1"],
          actual_ids: ["f0:r1"],
          expected_amount: "20.00",
          actual_amount: "10.00",
          difference: "-10.00",
          currency: "AUD",
          reasons: [],
          method: "manual",
          reason: "Checked sources",
          fields: {},
        },
      ],
    },
    input,
  )
  expect(csv).toContain("first.csv · Row 2 | second.csv · Row 2")
  expect(csv).toContain("payroll.csv · Row 2")
})

async function uploadExpected(file: File, value?: FileInspection) {
  if (value) vi.mocked(inspectComparisonFile).mockResolvedValueOnce(value)
  const panel = within(screen.getByRole("region", { name: "Expected file" }))
  fireEvent.change(
    panel.getByLabelText(/Choose expected file|Replace expected file/),
    { target: { files: [file] } },
  )
  await panel.findByText(value?.file_name ?? file.name)
  return panel
}

test("mixed payroll exports keep unconfirmed amounts and allow per-row detail overrides", async () => {
  render(<FileComparisonPage />)
  await load()
  const panel = within(screen.getByRole("region", { name: "Actual file" }))
  const compare = screen.getByRole("button", { name: "Compare reviewed files" })
  const submittedScope = () => {
    const sources = vi.mocked(compareFiles).mock.lastCall![0].actual
    return (Array.isArray(sources) ? sources[0] : sources).rows[0].amount_scope
  }
  await userEvent.click(compare)
  expect(submittedScope()).toBe("unconfirmed")
  fireEvent.click(panel.getByText(/^Reviewed ·/))
  await userEvent.selectOptions(panel.getByLabelText("Amounts in this file"), "summary")
  expect(compare).toHaveProperty("disabled", true)
  fireEvent.click(panel.getByText("Row 2 · P-1 · 400.00"))
  const override = panel.getByLabelText("Amount scope for Row 2")
  await userEvent.selectOptions(override, "payment")
  await userEvent.click(panel.getByRole("checkbox", { name: /I checked all pages/ }))
  await userEvent.click(compare)
  expect(submittedScope()).toBe("payment")
  fireEvent.click(panel.getByText(/^Reviewed ·/))
  await userEvent.selectOptions(override, "")
  await userEvent.click(panel.getByRole("checkbox", { name: /I checked all pages/ }))
  await userEvent.click(compare)
  expect(submittedScope()).toBe("summary")
})

test.each([new Error("File parser unavailable"), null])(
  "upload failure remains local to its source and can be retried",
  async (cause) => {
    vi.mocked(inspectComparisonFile).mockRejectedValueOnce(cause)
    render(<FileComparisonPage />)
    const panel = within(screen.getByRole("region", { name: "Expected file" }))
    fireEvent.change(panel.getByLabelText("Choose expected file"), {
      target: { files: [new File(["x"], "first.csv")] },
    })
    expect((await panel.findByRole("alert")).textContent).toBe(
      cause instanceof Error
        ? cause.message
        : "The comparison could not be completed.",
    )
    await uploadExpected(new File(["x"], "retry.csv"))
    expect(panel.queryByRole("alert")).toBeNull()
  },
)
test("drop zone rejects multiple files and accepts one source with its extracted warnings", async () => {
  render(<FileComparisonPage />)
  const zone = screen
    .getByRole("region", { name: "Expected file" })
    .querySelector(".file-drop")!
  fireEvent.dragOver(zone)
  fireEvent.drop(zone, {
    dataTransfer: {
      files: [new File(["a"], "a.csv"), new File(["b"], "b.csv")],
    },
  })
  expect(screen.getByRole("alert").textContent).toBe(
    "Choose one file for this side.",
  )
  expect(inspectComparisonFile).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText("Choose expected file"), {
    target: { files: null },
  })
  expect(inspectComparisonFile).not.toHaveBeenCalled()
  vi.mocked(inspectComparisonFile).mockResolvedValueOnce({
    ...inspection("dropped.csv"),
    warnings: ["Check handwritten amounts"],
  })
  fireEvent.drop(zone, {
    dataTransfer: { files: [new File(["a"], "dropped.csv")] },
  })
  await screen.findByText("Check handwritten amounts")
})
test("original PDF object URL is revoked on replacement and when its source panel unmounts", async () => {
  const view = render(<FileComparisonPage />)
  const panel = await uploadExpected(new File(["pdf"], "letter.pdf"), {
    ...inspection("letter.pdf"),
    page_text: ["First page", ""],
  })
  expect(
    panel.getByRole("link", { name: "Open original PDF" }).getAttribute("href"),
  ).toBe("blob:comparison-source")
  expect(panel.getByText("First page")).toBeTruthy()
  expect(panel.getByText(/No embedded text/)).toBeTruthy()
  await uploadExpected(new File(["new pdf"], "replacement.pdf"))
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce()
  view.unmount()
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
})
test("late rejected upload from a removed scope cannot display an error in the new scope", async () => {
  const pending = deferred<FileInspection>()
  vi.mocked(inspectComparisonFile).mockReturnValue(pending.promise)
  const view = render(<FileComparisonPage />)
  fireEvent.change(screen.getByLabelText("Choose expected file"), {
    target: { files: [new File(["a"], "old.csv")] },
  })
  const signal = vi.mocked(inspectComparisonFile).mock.calls[0][1]!
  scope.value = "new-team"
  view.rerender(<FileComparisonPage />)
  expect(signal.aborted).toBe(true)
  await act(async () => pending.reject("late"))
  expect(screen.queryByRole("alert")).toBeNull()
})
test("manual transcription requires a real source location and preserves explicit currency, basis and edits", async () => {
  render(<FileComparisonPage />)
  const panel = await uploadExpected(new File(["pdf"], "scan.pdf"), {
    file_name: "scan.pdf",
    sha256: "c".repeat(64),
    warnings: [],
    page_text: [""],
    tables: [],
  })
  fireEvent.click(
    panel.getByRole("button", { name: "Add a row from the source" }),
  )
  expect(panel.getByRole("alert").textContent).toContain("source page / row")
  fireEvent.click(
    panel.getByText(
      /Manual transcription — enter source page\/row · No identifier/,
    ),
  )
  fireEvent.change(panel.getByLabelText("Source page / row"), {
    target: { value: "" },
  })
  fireEvent.change(panel.getByLabelText("Source page / row"), {
    target: { value: "PDF page 1, row 4" },
  })
  fireEvent.change(panel.getByLabelText("Expected PDF page 1, row 4 Name"), {
    target: { value: "Synthetic recipient" },
  })
  fireEvent.change(panel.getByLabelText("Expected PDF page 1, row 4 Amount"), {
    target: { value: "120.00" },
  })
  fireEvent.change(
    panel.getByLabelText("Expected PDF page 1, row 4 Currency"),
    { target: { value: "AUD" } },
  )
  fireEvent.change(
    panel.getByLabelText("Expected PDF page 1, row 4 Amount basis"),
    { target: { value: "above_ea" } },
  )
  expect(panel.queryByRole("alert")).toBeNull()
  expect(
    panel
      .getByRole("checkbox", { name: /I checked all pages/ })
      .matches(":disabled"),
  ).toBe(false)
  fireEvent.change(
    panel.getByLabelText("Expected Manually transcribed rows Amount column"),
    { target: { value: "" } },
  )
  expect(
    panel.getByLabelText("Expected PDF page 1, row 4 Amount"),
  ).toHaveProperty("value", "")
  fireEvent.change(
    panel.getByLabelText("Expected Manually transcribed rows Currency column"),
    { target: { value: "" } },
  )
  fireEvent.change(
    panel.getByLabelText("Currency when there is no mapped currency column"),
    { target: { value: "AUD" } },
  )
  expect(
    panel.getByLabelText("Expected PDF page 1, row 4 Currency"),
  ).toHaveProperty("value", "AUD")
  fireEvent.change(
    panel.getByLabelText(
      "Expected Manually transcribed rows Amount basis column",
    ),
    { target: { value: "" } },
  )
  fireEvent.change(
    panel.getByLabelText("Amount basis when there is no mapped basis column"),
    { target: { value: "above_ea" } },
  )
  expect(
    panel.getByLabelText("Expected PDF page 1, row 4 Amount basis"),
  ).toHaveProperty("value", "above_ea")
})
test("row exclusions require reasons and restoring a row removes its exclusion from the comparison", async () => {
  render(<FileComparisonPage />)
  await load()
  const panel = within(screen.getByRole("region", { name: "Expected file" }))
  fireEvent.click(panel.getByText(/^Reviewed ·/))
  fireEvent.click(panel.getByText("Row 2 · P-1 · 400.00"))
  fireEvent.click(panel.getByRole("checkbox", { name: "Exclude this row" }))
  fireEvent.change(panel.getByLabelText("Reason for excluding Row 2"), {
    target: { value: "Header total, not a payment" },
  })
  expect(panel.queryByRole("alert")).toBeNull()
  expect(
    panel
      .getByRole("checkbox", { name: /I checked all pages/ })
      .matches(":disabled"),
  ).toBe(true)
  fireEvent.click(panel.getByRole("checkbox", { name: "Exclude this row" }))
  expect(panel.queryByLabelText("Reason for excluding Row 2")).toBeNull()
  fireEvent.change(panel.getByLabelText("Expected CSV Payment ID column"), {
    target: { value: "1" },
  })
  expect(panel.getByLabelText("Expected Row 2 Payment ID")).toHaveProperty(
    "value",
    "400.00",
  )
})
test("large sources paginate extracted rows and enforce the aggregate 500-row limit across files", async () => {
  const many = (name: string, count: number, hash: string) => {
    const data = inspection(name)
    data.sha256 = hash.repeat(64)
    data.tables[0].rows = Array.from({ length: count }, (_, i) => ({
      id: `r${i}`,
      location: `Row ${i + 2}`,
      cells: [`P-${i}`, "1.00"],
      issues: [],
    }))
    return data
  }
  render(<FileComparisonPage />)
  const panel = await uploadExpected(
    new File(["a"], "many.csv"),
    many("many.csv", 500, "a"),
  )
  expect(
    panel
      .getByRole("button", { name: "Add a row from the source" })
      .matches(":disabled"),
  ).toBe(true)
  fireEvent.click(panel.getByRole("button", { name: "Next rows" }))
  expect(panel.getByText("21–40 of 500")).toBeTruthy()
  fireEvent.click(panel.getByRole("button", { name: "Previous rows" }))
  expect(panel.getByText("1–20 of 500")).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", { name: "Add another expected file" }),
  )
  vi.mocked(inspectComparisonFile).mockResolvedValueOnce(
    many("extra.csv", 1, "b"),
  )
  const extra = within(screen.getByRole("region", { name: "Expected file 2" }))
  fireEvent.change(extra.getByLabelText("Choose expected file"), {
    target: { files: [new File(["b"], "extra.csv")] },
  })
  await screen.findByText(
    "Include at most 500 rows across all files on each side.",
  )
  expect(
    screen
      .getByRole("button", { name: "Compare reviewed files" })
      .matches(":disabled"),
  ).toBe(true)
})
test("manual grouping records its explanation, reserves selected rows and can be removed without recording payments", async () => {
  render(<FileComparisonPage />)
  await load()
  const results = within(
    screen.getByRole("region", { name: "File comparison" }),
  )
  fireEvent.click(results.getByText("Matching options"))
  expect(results.getByLabelText("Identifier rule")).toHaveProperty("value", "any_unique")
  fireEvent.change(results.getByLabelText("Identifier rule"), { target: { value: "all" } })
  fireEvent.click(results.getByRole("checkbox", { name: "Payment reference" }))
  fireEvent.click(results.getByRole("checkbox", { name: "Payment ID" }))
  expect(
    screen.getByText("No automatic pairing selected. Use manual groups below."),
  ).toBeTruthy()
  fireEvent.click(results.getByRole("checkbox", { name: "Payment reference" }))
  fireEvent.click(screen.getByText("Pair rows manually / compare a group"))
  await userEvent.selectOptions(screen.getByLabelText("Expected rows"), "f0:r1")
  await userEvent.selectOptions(screen.getByLabelText("Actual rows"), "f0:r1")
  fireEvent.change(screen.getByLabelText("Why these rows belong together"), {
    target: { value: "  Checked instalment relationship  " },
  })
  fireEvent.click(
    screen.getByRole("button", { name: "Apply group and compare" }),
  )
  await screen.findByRole("button", { name: "Export CSV report" })
  expect(compareFiles).toHaveBeenLastCalledWith(
    expect.objectContaining({
      match_fields: ["reference"],
      match_mode: "all",
      manual_groups: [
        {
          expected_ids: ["f0:r1"],
          actual_ids: ["f0:r1"],
          reason: "Checked instalment relationship",
        },
      ],
    }),
    expect.any(AbortSignal),
  )
  expect(
    within(screen.getByLabelText("Expected rows")).queryByRole("option"),
  ).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Remove group 1" }))
  expect(screen.queryByRole("button", { name: "Export CSV report" })).toBeNull()
  expect(
    within(screen.getByLabelText("Expected rows")).getByRole("option"),
  ).toBeTruthy()
})
test.each([new Error("Comparison unavailable"), null])(
  "comparison failure preserves reviewed sources for another attempt",
  async (cause) => {
    vi.mocked(compareFiles).mockRejectedValue(cause)
    render(<FileComparisonPage />)
    await load()
    fireEvent.click(
      screen.getByRole("button", { name: "Compare reviewed files" }),
    )
    expect((await screen.findByRole("alert")).textContent).toBe(
      cause instanceof Error
        ? cause.message
        : "The comparison could not be completed.",
    )
    expect(
      screen
        .getByRole("button", { name: "Compare reviewed files" })
        .matches(":disabled"),
    ).toBe(false)
  },
)
test.each([true, false])(
  "scope change aborts comparison response (reject %s)",
  async (rejects) => {
    const pending = deferred<FileComparison>()
    vi.mocked(compareFiles).mockReturnValue(pending.promise)
    const view = render(<FileComparisonPage />)
    await load()
    fireEvent.click(
      screen.getByRole("button", { name: "Compare reviewed files" }),
    )
    const signal = vi.mocked(compareFiles).mock.calls[0][1]!
    scope.value = "other-team"
    view.rerender(<FileComparisonPage />)
    expect(signal.aborted).toBe(true)
    await act(async () =>
      rejects ? pending.reject(new Error("late")) : pending.resolve(result),
    )
    expect(
      screen.queryByRole("button", { name: "Export CSV report" }),
    ).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
test("all differences remain inspectable through filters, search, pagination and both exports", async () => {
  vi.mocked(compareFiles).mockResolvedValue({
    ...result,
    rows: Array.from({ length: 28 }, (_, i) => ({
      id: String(i),
      status: i === 0 ? "matched" : i === 1 ? "missing_actual" : "difference",
      expected_ids: ["f0:r1"],
      actual_ids: i === 1 ? [] : ["f0:r1"],
      expected_amount: "400.00",
      actual_amount: i === 1 ? null : "390.00",
      difference: i === 1 ? null : "-10.00",
      currency: i === 1 ? null : "AUD",
      reasons: [`Finding ${i}`],
      method: i === 0 ? "identifier" : i === 1 ? "unpaired" : "manual",
      reason: i > 1 ? "Verified related rows" : "",
      fields: { program: { expected: [], actual: ["Course A"] } },
    })),
    summary: {
      ...result.summary,
      matched: 1,
      difference: 26,
      missing_actual: 1,
    },
  })
  render(<FileComparisonPage />)
  await load()
  fireEvent.click(
    screen.getByRole("button", { name: "Compare reviewed files" }),
  )
  await screen.findByRole("button", { name: "Export CSV report" })
  expect(screen.queryByText("Finding 0")).toBeNull()
  expect(screen.getByText("Finding 25")).toBeTruthy()
  expect(screen.queryByText("Finding 27")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Show 25 more" }))
  expect(screen.getByText("Finding 27")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Show"), { target: { value: "all" } })
  expect(screen.getByText("Finding 0")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Show"), {
    target: { value: "missing_actual" },
  })
  expect(screen.getByText("Unknown amount")).toBeTruthy()
  expect(screen.getByText("Not comparable")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Search results"), {
    target: { value: "no such value" },
  })
  expect(screen.getByText("No results in this view.")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Search results"), {
    target: { value: "finding 1" },
  })
  expect(screen.getByText("Finding 1")).toBeTruthy()
  fireEvent.click(screen.getByText("Compared fields"))
  expect(screen.getByText("Expected: Missing")).toBeTruthy()
  expect(screen.getByText("Actual: Course A")).toBeTruthy()
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const filenames: string[] = []
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function (this: HTMLAnchorElement) {
      filenames.push(this.download)
    },
  )
  fireEvent.click(screen.getByRole("button", { name: "Export CSV report" }))
  fireEvent.click(screen.getByRole("button", { name: "Export review details" }))
  expect(filenames).toEqual([
    "payment-file-comparison.csv",
    "payment-file-comparison-review.json",
  ])
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2)
})
test("leaving a populated comparison warns about unsaved review work", async () => {
  render(<FileComparisonPage />)
  const emptyEvent = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(emptyEvent)
  expect(emptyEvent.defaultPrevented).toBe(false)
  await uploadExpected(new File(["a"], "source.csv"))
  const populatedEvent = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(populatedEvent)
  expect(populatedEvent.defaultPrevented).toBe(true)
})

test("protects the first visible review immediately and releases it on unmount", async () => {
  function leaveIsPrevented() {
    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  let protectedAtFirstReview: boolean | undefined
  const view = render(
    <Profiler
      id="comparison"
      onRender={() => {
        // The parent profiler observes the committed review before passive effects run.
        if (protectedAtFirstReview === undefined && screen.queryByText("source.csv")) {
          protectedAtFirstReview = leaveIsPrevented()
        }
      }}
    >
      <FileComparisonPage />
    </Profiler>,
  )
  expect(leaveIsPrevented()).toBe(false)
  await uploadExpected(new File(["a"], "source.csv"))
  expect(protectedAtFirstReview).toBe(true)
  view.unmount()
  expect(leaveIsPrevented()).toBe(false)
})

test("an exported review can be reopened and is compared again by the server", async () => {
  const exported: Blob[] = []
  URL.createObjectURL = vi.fn((blob: Blob) => {
    exported.push(blob)
    return "blob:export"
  })
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
  const view = render(<FileComparisonPage />)
  await load()
  await userEvent.click(screen.getByRole("button", { name: "Compare reviewed files" }))
  fireEvent.click(await screen.findByRole("button", { name: "Export review details" }))
  const saved = await exported.at(-1)!.text()
  const firstInput = vi.mocked(compareFiles).mock.lastCall![0]
  view.unmount()
  vi.mocked(compareFiles).mockClear()
  render(<FileComparisonPage />)
  fireEvent.change(screen.getByLabelText("Open saved review"), {
    target: { files: [new File([saved], "saved-review.json", { type: "application/json" })] },
  })
  expect(await screen.findByText(/Reopened saved-review.json\. .* and compared again; the original files were not read again\./)).toBeTruthy()
  expect(compareFiles).toHaveBeenCalledTimes(1)
  expect(vi.mocked(compareFiles).mock.lastCall![0]).toEqual(firstInput)
  await screen.findByRole("button", { name: "Export CSV report" })
})

test("a file that is not a saved review is refused without changing the workspace", async () => {
  render(<FileComparisonPage />)
  fireEvent.change(screen.getByLabelText("Open saved review"), {
    target: { files: [new File(['{"version":2}'], "other.json")] },
  })
  expect((await screen.findByRole("alert")).textContent).toBe(
    "This file is not a saved comparison review from EA Tracker.",
  )
  expect(compareFiles).not.toHaveBeenCalled()
})

test("saved reviews are validated field by field", async () => {
  const { parseSavedReview } = await import("./FileComparisonPage.tsx")
  const source = {
    file: inspection("a.csv"), mappings: [{ payment_id: 0, amount: 1 }], edits: {}, excluded: {},
    currency: "AUD", basis: "above_ea", amountScope: "payment", rowScopes: {}, reviewed: true,
  }
  const valid = { version: 2, expected: [{ id: "e", source }], actual: [{ id: "a", source }], input: { match_fields: ["payment_id"], manual_groups: [] } }
  expect(parseSavedReview(JSON.stringify(valid))).toMatchObject({ keys: ["payment_id"], matchMode: "all", groups: [] })
  expect(parseSavedReview(JSON.stringify({ ...valid, input: { ...valid.input, match_mode: "any_unique" } }))?.matchMode).toBe("any_unique")
  const invalid = [
    "not json",
    JSON.stringify({ ...valid, version: 1 }),
    JSON.stringify({ ...valid, expected: [] }),
    JSON.stringify({ ...valid, expected: Array(6).fill({ id: "e", source }) }),
    JSON.stringify({ ...valid, actual: [{ id: "a", source: { ...source, mappings: [] } }] }),
    JSON.stringify({ ...valid, actual: [{ id: "a", source: { ...source, file: { ...source.file, sha256: "x" } } }] }),
    JSON.stringify({ ...valid, actual: [{ id: "a", source: { ...source, amountScope: "other" } }] }),
    JSON.stringify({ ...valid, actual: [{ id: "a", source: { ...source, edits: { r1: { amount: 1 } } } }] }),
    JSON.stringify({ ...valid, input: { ...valid.input, match_fields: ["name"] } }),
    JSON.stringify({ ...valid, input: { ...valid.input, match_fields: ["payment_id", "payment_id"] } }),
    JSON.stringify({ ...valid, input: { ...valid.input, match_mode: "fuzzy" } }),
    JSON.stringify({ ...valid, input: { ...valid.input, manual_groups: [{ expected_ids: [1], actual_ids: [], reason: "x" }] } }),
    JSON.stringify({ ...valid, input: undefined }),
  ]
  for (const text of invalid) expect(parseSavedReview(text)).toBeNull()
})
