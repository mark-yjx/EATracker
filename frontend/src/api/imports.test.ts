import assert from "node:assert/strict"
import { test, vi } from "vitest"
import {
  confirmImport,
  getImport,
  guidanceFor,
  previewImport,
  whereOf,
} from "./imports.ts"
import { ApiError } from "./http.ts"

const envelope = (
  status: number,
  code: string,
  message: string,
  fields?: Record<string, string>,
) =>
  Response.json(
    {
      error: { code, message, ...(fields ? { fields } : {}) },
      request_id: "req-1",
    },
    { status },
  )

test("preview sends the file as the raw body with its encoded name and no JSON content type", async () => {
  let seen: { path: string; init: RequestInit } | undefined
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    seen = { path, init }
    return Response.json({ id: "b-1" }, { status: 201 })
  })
  const file = new File(["Payment Reference,Title\n"], "Q4 payments é.csv", {
    type: "text/csv",
  })
  await previewImport(file)
  assert.equal(seen?.path, "/api/case-imports/preview")
  assert.equal(seen?.init.method, "POST")
  assert.equal(seen?.init.body, file)
  const headers = seen?.init.headers as Record<string, string>
  assert.equal(headers["Content-Type"], "text/csv")
  assert.equal(decodeURIComponent(headers["X-File-Name"]), "Q4 payments é.csv")
})

test("a file without a type falls back to octet-stream", async () => {
  let headers: Record<string, string> = {}
  vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
    headers = (init.headers as Record<string, string>)
    return Response.json({}, { status: 201 })
  })
  await previewImport(new File(["x"], "a.csv"))
  assert.equal(headers["Content-Type"], "application/octet-stream")
})

test("reading a batch uses the batch id and confirmation sends ids only as JSON", async () => {
  const calls: { path: string; method: string; body: unknown }[] = []
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    calls.push({ path, method: init.method ?? "GET", body: init.body })
    return Response.json({ id: "b 1" })
  })
  await getImport("b 1")
  await confirmImport("b 1", {
    preview_version: 2,
    excluded_row_ids: ["r1"],
    group_choices: [{ group_id: "g", row_id: null }],
  })
  assert.equal(calls[0].path, "/api/case-imports/b%201")
  assert.equal(calls[1].path, "/api/case-imports/b%201/confirm")
  assert.equal(calls[1].method, "POST")
  assert.deepEqual(JSON.parse(String(calls[1].body)), {
    preview_version: 2,
    excluded_row_ids: ["r1"],
    group_choices: [{ group_id: "g", row_id: null }],
  })
})

test("whole-file errors name each column or sheet to correct", async () => {
  vi.stubGlobal("fetch", async () =>
    envelope(
      422,
      "IMPORT_FILE_INVALID",
      "The columns do not match the import template.",
      {
        "columns.Owner":
          "This column is not part of the template. Remove it or fix its name.",
        "sheets.Extra": "Remove this sheet.",
      },
    ),
  )
  const error = await previewImport(new File(["x"], "a.csv")).catch((e) => e)
  assert.ok(error instanceof ApiError)
  const guidance = guidanceFor(error)
  assert.equal(guidance.title, "The columns do not match the import template.")
  assert.deepEqual(
    guidance.items.map((i) => i.where),
    ['Column "Owner"', 'Sheet "Extra"'],
  )
  assert.match(guidance.hint, /Nothing was saved/)
})

test("too large, wrong type, access and network failures each tell the user what to do", () => {
  const make = (status: number, code: string) =>
    new ApiError(status, code, "m", {}, "req-9", {})
  assert.match(
    guidanceFor(make(413, "IMPORT_TOO_LARGE")).title,
    /100 records and 1 MiB/,
  )
  assert.match(guidanceFor(make(413, "IMPORT_TOO_LARGE")).hint, /Split/)
  assert.match(
    guidanceFor(make(415, "IMPORT_UNSUPPORTED_TYPE")).hint,
    /CSV UTF-8/,
  )
  assert.match(guidanceFor(make(403, "FORBIDDEN")).title, /cannot import/)
  assert.match(guidanceFor(make(404, "NOT_FOUND")).hint, /another team/)
  assert.match(
    guidanceFor(new TypeError("x")).hint,
    /instead of uploading the file twice/,
  )
  assert.match(guidanceFor(make(500, "OTHER")).hint, /req-9/)
})

test("location keys read as words", () => {
  assert.equal(whereOf("file"), "File")
  assert.equal(whereOf("columns.Rate"), 'Column "Rate"')
  assert.equal(whereOf("sheets"), "Sheets")
})

test("busy import guidance and unknown field locations retain actionable details", () => {
  const error = new ApiError(503, "SERVICE_UNAVAILABLE", "", {}, undefined, {})
  assert.equal(guidanceFor(error).title, "The service is busy.")
  assert.equal(whereOf("records.7"), "records.7")
})
