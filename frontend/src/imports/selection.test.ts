import assert from "node:assert/strict"
import { test } from "vitest"
import type { ImportBatch, ImportRow, RowStatus } from "../api/imports.ts"
import {
  canConfirm,
  changesOf,
  checkFile,
  chooseInGroup,
  confirmRequest,
  differingFields,
  displayImportValue,
  initialSelection,
  isSelected,
  outcomeOf,
  resultCounts,
  summarize,
  toggleRow,
  unresolvedGroupIds,
} from "./selection.ts"

const GROUP = "g-1"
function row(
  id: string,
  status: RowStatus,
  extra: Partial<ImportRow> = {},
): ImportRow {
  return {
    row_id: id,
    row_number: Number(id.replace(/\D/g, "")) || 1,
    location: `Record ${id}`,
    cell_refs: {},
    payment_reference: `REF-${id}`,
    status,
    selectable: status === "ready" || status === "choice_required",
    selected_by_default: status === "ready",
    conflict_group_id: null,
    original: {},
    values: {},
    normalizations: [],
    errors: {},
    matches: null,
    case_id: null,
    ...extra,
  }
}
function batch(
  rows: ImportRow[],
  status: ImportBatch["status"] = "previewed",
): ImportBatch {
  const groupRows = rows.filter((r) => r.conflict_group_id === GROUP)
  return {
    id: "b-1",
    status,
    file_name: "f.csv",
    file_format: "csv",
    preview_version: 3,
    row_count: rows.length,
    counts: {
      ready: 0,
      choice_required: 0,
      duplicate: 0,
      conflict: 0,
      invalid: 0,
    },
    conflict_groups: groupRows.length
      ? [
          {
            group_id: GROUP,
            payment_reference: "REF-X",
            row_ids: groupRows.map((r) => r.row_id),
            row_numbers: groupRows.map((r) => r.row_number),
          },
        ]
      : [],
    rows,
    created_at: "2026-10-19T00:00:00Z",
    expires_at: "2026-10-20T00:00:00Z",
    confirmed_at: null,
    confirmed_by_user_id: null,
    result: null,
  }
}
const mixed = () =>
  batch([
    row("r1", "ready", {
      normalizations: [
        { field: "payment_reference", reason: "Converted to upper case." },
      ],
    }),
    row("r2", "ready"),
    row("r3", "duplicate"),
    row("r4", "conflict"),
    row("r5", "invalid", { errors: { subject: "Enter the Title." } }),
    row("r6", "choice_required", { conflict_group_id: GROUP }),
    row("r7", "choice_required", { conflict_group_id: GROUP }),
  ])

test("ready rows start selected and conflict groups start unresolved, never first-row-wins", () => {
  const b = mixed()
  const s = initialSelection(b)
  assert.deepEqual(s.excluded, [])
  assert.deepEqual(unresolvedGroupIds(b, s), [GROUP])
  assert.equal(canConfirm(b, s), false)
  const sum = summarize(b, s)
  assert.equal(sum.create, 2)
  assert.equal(sum.undecided, 2)
})

test("choosing one candidate resolves the group and the other is not chosen", () => {
  const b = mixed()
  const s = chooseInGroup(initialSelection(b), GROUP, "r7")
  assert.equal(canConfirm(b, s), true)
  const sum = summarize(b, s)
  assert.equal(sum.create, 3)
  assert.equal(sum.notChosen, 1)
  assert.equal(sum.undecided, 0)
})

test("leaving a whole group out resolves it and counts every candidate as excluded", () => {
  const b = mixed()
  const s = chooseInGroup(initialSelection(b), GROUP, null)
  assert.equal(canConfirm(b, s), true)
  const sum = summarize(b, s)
  assert.equal(sum.create, 2)
  assert.equal(sum.excluded, 2)
})

test("every row is counted exactly once whatever the choices", () => {
  const b = mixed()
  let s = initialSelection(b)
  const total = (x: ReturnType<typeof summarize>) =>
    x.create +
    x.duplicates +
    x.conflicts +
    x.invalid +
    x.excluded +
    x.notChosen +
    x.undecided
  assert.equal(total(summarize(b, s)), b.row_count)
  s = toggleRow(s, b.rows[0])
  assert.equal(total(summarize(b, s)), b.row_count)
  s = chooseInGroup(s, GROUP, "r6")
  assert.equal(total(summarize(b, s)), b.row_count)
})

test("unticking a ready row excludes it and ticking again restores it; other statuses cannot be toggled", () => {
  const b = mixed()
  let s = toggleRow(initialSelection(b), b.rows[0])
  assert.deepEqual(s.excluded, ["r1"])
  assert.equal(summarize(b, s).excluded, 1)
  s = toggleRow(s, b.rows[0])
  assert.deepEqual(s.excluded, [])
  assert.equal(toggleRow(s, b.rows[2]), s)
  assert.equal(toggleRow(s, b.rows[4]), s)
})

test("summary counts selected rows that carry automatic changes", () => {
  const b = mixed()
  const s = initialSelection(b)
  assert.equal(summarize(b, s).changed, 1)
  assert.equal(summarize(b, toggleRow(s, b.rows[0])).changed, 0)
})

test("the confirm request carries ids and the preview version only", () => {
  const b = mixed()
  const s = chooseInGroup(
    toggleRow(initialSelection(b), b.rows[1]),
    GROUP,
    "r6",
  )
  assert.deepEqual(confirmRequest(b, s), {
    preview_version: 3,
    excluded_row_ids: ["r2"],
    group_choices: [{ group_id: GROUP, row_id: "r6" }],
  })
  assert.deepEqual(
    confirmRequest(b, chooseInGroup(initialSelection(b), GROUP, null))
      .group_choices,
    [{ group_id: GROUP, row_id: null }],
  )
})

test("stale ids for rows that are not ready are never sent as exclusions", () => {
  const b = mixed()
  const s = { excluded: ["r3", "r1", "missing"], choices: {} }
  assert.deepEqual(confirmRequest(b, s).excluded_row_ids, ["r1"])
})

test("an expired or confirmed batch cannot be confirmed again", () => {
  for (const status of ["expired", "confirmed"] as const) {
    const b = batch([row("r1", "ready")], status)
    assert.equal(canConfirm(b, initialSelection(b)), false)
  }
})

test("zero rows selected is a valid, explicit outcome", () => {
  const b = batch([row("r1", "ready"), row("r2", "invalid")])
  const s = toggleRow(initialSelection(b), b.rows[0])
  assert.equal(canConfirm(b, s), true)
  assert.equal(summarize(b, s).create, 0)
})

test("differing fields name only the values that disagree between candidates", () => {
  const a = row("r6", "choice_required", {
    values: { subject: "Course design", approved_hours: "10.00" },
  })
  const b = row("r7", "choice_required", {
    values: { subject: "Course design", approved_hours: "12.00" },
  })
  assert.deepEqual(differingFields([a, b]), ["approved_hours"])
})

test("changes list original and canonical values only where they differ", () => {
  const r = row("r1", "ready", {
    original: {
      payment_reference: " pay-1 ",
      subject: "Title",
      approved_hours: "7.5",
      agreed_rate: "450",
      business_reference: null,
    },
    values: {
      payment_reference: "PAY-1",
      subject: "Title",
      approved_hours: "7.50",
      agreed_rate: "450.00",
      business_reference: null,
    },
  })
  // Decimal padding alone ("7.5" → "7.50", "450" → "450.00") keeps the value, so it is not listed.
  assert.deepEqual(
    changesOf(r).map((c) => [c.label, c.original, c.canonical]),
    [["Payment Reference", " pay-1 ", "PAY-1"]],
  )
})

test("import dates display day first without changing identifiers or hiding invalid input", () => {
  assert.equal(
    displayImportValue("work_start_date", "2026-04-03"),
    "03/04/2026",
  )
  assert.equal(displayImportValue("work_end_date", "2026-12-31"), "31/12/2026")
  assert.equal(
    displayImportValue("work_start_date", "2026-02-30"),
    "2026-02-30",
  )
  assert.equal(
    displayImportValue("work_start_date", "31/02/2026"),
    "31/02/2026",
  )
  assert.equal(displayImportValue("work_start_date", null), "")
  assert.equal(
    displayImportValue("payment_reference", "2026-04-03"),
    "2026-04-03",
  )
  const r = row("r1", "ready", {
    original: { work_start_date: "03/04/2026", work_end_date: "30/04/2026" },
    values: { work_start_date: "2026-04-03", work_end_date: "2026-04-30" },
  })
  assert.deepEqual(changesOf(r), [])
  r.values.work_start_date = "2026-03-04"
  assert.deepEqual(
    changesOf(r).map((c) => c.field),
    ["work_start_date"],
  )
})

test("file pre-check rejects other types, empty and oversize files but not a 1 MiB file", () => {
  assert.match(checkFile({ name: "a.xls", size: 10 }) ?? "", /\.csv or \.xlsx/)
  assert.match(checkFile({ name: "a.xlsm", size: 10 }) ?? "", /\.csv or \.xlsx/)
  assert.match(checkFile({ name: "a.csv", size: 0 }) ?? "", /empty/)
  assert.match(
    checkFile({ name: "a.CSV", size: 1024 * 1024 + 1 }) ?? "",
    /1 MiB/,
  )
  assert.equal(checkFile({ name: "a.CSV", size: 1024 * 1024 }), null)
  assert.equal(checkFile({ name: "Q4 payments.xlsx", size: 5000 }), null)
})

test("outcomes of a confirmed batch separate created, skipped and deliberately left out", () => {
  const b = batch(
    [
      row("r1", "ready", { case_id: 11 }),
      row("r2", "ready"),
      row("r3", "duplicate"),
      row("r4", "conflict"),
      row("r5", "invalid"),
      row("r6", "choice_required", { conflict_group_id: GROUP, case_id: 12 }),
      row("r7", "choice_required", { conflict_group_id: GROUP }),
    ],
    "confirmed",
  )
  assert.deepEqual(b.rows.map(outcomeOf), [
    "created",
    "excluded",
    "duplicate",
    "conflict",
    "invalid",
    "created",
    "excluded",
  ])
  assert.deepEqual(resultCounts(b), {
    created: 2,
    duplicate: 1,
    conflict: 1,
    invalid: 1,
    excluded: 2,
  })
})

test("unselected default rows and unresolved malformed group retain every row in the summary", () => {
  const b = batch([
    row("r1", "ready", { selected_by_default: false }),
    row("r2", "choice_required"),
  ])
  const selected = initialSelection(b)
  assert.deepEqual(selected.excluded, ["r1"])
  assert.equal(summarize(b, selected).undecided, 1)
  assert.equal(summarize(b, selected).excluded, 1)
  assert.equal(toggleRow(selected, b.rows[1]), selected)
  assert.deepEqual(toggleRow(selected, b.rows[0]).excluded, [])
})
test("normalized chosen conflict candidates count as changed and unknown exclusions never reach confirmation", () => {
  const b = batch([
    row("r1", "choice_required", {
      conflict_group_id: GROUP,
      normalizations: [{ field: "subject", reason: "Whitespace removed" }],
    }),
    row("r2", "choice_required", { conflict_group_id: GROUP }),
  ])
  const selection = { excluded: ["foreign-row"], choices: { [GROUP]: "r1" } }
  assert.equal(summarize(b, selection).changed, 1)
  assert.deepEqual(confirmRequest(b, selection).excluded_row_ids, [])
  assert.deepEqual(
    confirmRequest(b, { excluded: [], choices: {} }).group_choices,
    [{ group_id: GROUP, row_id: null }],
  )
})
test("invalid literal dates and changed decimals remain visible while equal numeric padding is ignored", () => {
  assert.equal(
    displayImportValue("work_start_date", "not-a-date"),
    "not-a-date",
  )
  assert.deepEqual(
    changesOf(
      row("r1", "ready", {
        original: {
          approved_hours: "0007.500",
          agreed_rate: "abc",
          subject: "Old",
        },
        values: {
          approved_hours: "7.50",
          agreed_rate: "100.00",
          subject: "New",
        },
      }),
    ).map((c) => c.field),
    ["subject", "agreed_rate"],
  )
  assert.equal(displayImportValue("subject", null), "")
})

test("row selection requires a resolved choice group and never selects invalid rows", () => {
  const selection = { excluded: [], choices: { [GROUP]: "r1" } }
  assert.equal(
    isSelected(
      selection,
      row("r1", "choice_required", { conflict_group_id: GROUP }),
    ),
    true,
  )
  assert.equal(
    isSelected(
      selection,
      row("r2", "choice_required", { conflict_group_id: GROUP }),
    ),
    false,
  )
  assert.equal(isSelected(selection, row("r3", "choice_required")), false)
  assert.equal(isSelected(selection, row("r4", "invalid")), false)
})
