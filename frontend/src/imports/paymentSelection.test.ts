import assert from "node:assert/strict"
import { test } from "vitest"
import type { PaymentPreview, PaymentRow } from "../api/paymentIntake.ts"
import { toBase64 } from "../api/paymentIntake.ts"
import {
  confirmBlocker,
  confirmRequest,
  confirmedSelection,
  initialPaymentSelection,
  openingSelection,
  paymentSummary,
  setKeepSeparate,
  togglePaymentRow,
  undecidedRows,
} from "./paymentSelection.ts"

const row = (id: string, extra: Partial<PaymentRow> = {}): PaymentRow => ({
  row_id: id,
  row_number: 1,
  location: "Row 1",
  status: "new",
  selectable: true,
  selected_by_default: true,
  requires_decision: false,
  original: {},
  values: {},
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
const batch = (
  rows: PaymentRow[],
  status: PaymentPreview["status"] = "previewed",
) => ({ id: "b", status, rows, row_count: rows.length }) as PaymentPreview

const rows = [
  row("new"),
  row("repeat", {
    status: "repeat",
    selectable: false,
    selected_by_default: false,
  }),
  row("dup", {
    status: "possible_duplicate",
    requires_decision: true,
    selected_by_default: false,
  }),
  row("bad", {
    status: "invalid",
    selectable: false,
    selected_by_default: false,
  }),
]

test("only new evidence starts selected; a possible duplicate never does", () => {
  assert.deepEqual(initialPaymentSelection(batch(rows)).selected, ["new"])
  assert.deepEqual(
    initialPaymentSelection(
      batch([
        row("dup", { requires_decision: true, selected_by_default: true }),
      ]),
    ).selected,
    [],
  )
})

test("rows the server marks not selectable cannot be selected", () => {
  const start = initialPaymentSelection(batch(rows))
  assert.equal(togglePaymentRow(start, rows[1]), start)
  assert.equal(
    setKeepSeparate(start, rows[0], true),
    start,
    "keep-separate only applies to a possible duplicate",
  )
})

test("a selected possible duplicate blocks confirmation until it is kept separate", () => {
  let selection = togglePaymentRow(
    initialPaymentSelection(batch(rows)),
    rows[2],
  )
  assert.equal(undecidedRows(batch(rows), selection).length, 1)
  assert.match(
    confirmBlocker(batch(rows), selection) ?? "",
    /possible duplicate/,
  )
  selection = setKeepSeparate(selection, rows[2], true)
  assert.equal(confirmBlocker(batch(rows), selection), null)
  assert.deepEqual(confirmRequest(batch(rows), selection), {
    selected_row_ids: ["new", "dup"],
    keep_separate_row_ids: ["dup"],
  })
})

test("unticking a kept-separate row drops the decision with it", () => {
  const kept = setKeepSeparate(
    initialPaymentSelection(batch(rows)),
    rows[2],
    true,
  )
  const off = togglePaymentRow(kept, rows[2])
  assert.deepEqual(off, { selected: ["new"], keepSeparate: [] })
  assert.deepEqual(setKeepSeparate(kept, rows[2], false), {
    selected: ["new"],
    keepSeparate: [],
  })
})

test("nothing is confirmed from an empty selection or a closed preview", () => {
  assert.match(
    confirmBlocker(batch(rows), { selected: [], keepSeparate: [] }) ?? "",
    /at least one/,
  )
  assert.match(
    confirmBlocker(
      batch(rows, "confirmed"),
      initialPaymentSelection(batch(rows)),
    ) ?? "",
    /no longer open/,
  )
})

test("the request never carries a row the server did not allow", () => {
  const request = confirmRequest(batch(rows), {
    selected: ["new", "repeat", "ghost"],
    keepSeparate: ["repeat"],
  })
  assert.deepEqual(request, {
    selected_row_ids: ["new"],
    keep_separate_row_ids: [],
  })
})

test("every row is counted once by its server status", () => {
  const summary = paymentSummary(
    batch(rows),
    initialPaymentSelection(batch(rows)),
  )
  assert.deepEqual(summary, {
    new: 1,
    repeat: 1,
    source_conflict: 0,
    possible_duplicate: 1,
    invalid: 1,
    selected: 1,
  })
})

test("base64 matches the platform encoder for binary bytes and large inputs", () => {
  const bytes = Uint8Array.from({ length: 70000 }, (_, i) => (i * 31) % 256)
  assert.equal(toBase64(bytes), Buffer.from(bytes).toString("base64"))
  assert.equal(toBase64(new Uint8Array()), "")
})

test("a confirmed preview ticks only the rows the server recorded, never the defaults", () => {
  const done = batch(
    [
      row("new", { decision: "imported" }),
      row("skipped", { selected_by_default: true, decision: null }),
      row("dup", { requires_decision: true, decision: "keep_separate" }),
    ],
    "confirmed",
  )
  assert.deepEqual(confirmedSelection(done), {
    selected: ["new", "dup"],
    keepSeparate: ["dup"],
  })
  assert.deepEqual(
    openingSelection(done, { selected: ["skipped"], keepSeparate: [] }),
    { selected: ["new", "dup"], keepSeparate: ["dup"] },
  )
})

test("an open preview starts from saved choices or the defaults, an expired one from nothing", () => {
  assert.deepEqual(
    openingSelection(batch(rows), { selected: ["dup"], keepSeparate: [] }),
    { selected: ["dup"], keepSeparate: [] },
  )
  assert.deepEqual(openingSelection(batch(rows), null), {
    selected: ["new"],
    keepSeparate: [],
  })
  assert.deepEqual(
    openingSelection(batch(rows, "expired"), {
      selected: ["new"],
      keepSeparate: [],
    }),
    { selected: [], keepSeparate: [] },
  )
})

test("reconfirming keep-separate removes only its prior decision and never duplicates the row", () => {
  const duplicate = row("dup", { requires_decision: true })
  const start = { selected: ["dup", "other"], keepSeparate: ["dup", "other"] }
  assert.deepEqual(setKeepSeparate(start, duplicate, true), {
    selected: ["dup", "other"],
    keepSeparate: ["other", "dup"],
  })
  assert.deepEqual(setKeepSeparate(start, duplicate, false), {
    selected: ["other"],
    keepSeparate: ["other"],
  })
})
