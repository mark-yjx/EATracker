import { afterEach, expect, test, vi } from "vitest"
import { loadDemoLogins, parseDemoLogins } from "./demoLogin.ts"
const account = {
  label: "Synthetic operator",
  username: "synthetic-ops",
  password: "synthetic-only",
}
afterEach(() => vi.unstubAllGlobals())

test("a bounded explicitly published demo account is retained exactly", () => {
  expect(parseDemoLogins({ accounts: [account] })).toEqual([account])
  expect(parseDemoLogins({ accounts: [] })).toEqual([])
})

test.each([
  null,
  false,
  "accounts",
  {},
  { accounts: {} },
  { accounts: Array(11).fill(account) },
  { accounts: [null] },
  { accounts: ["string"] },
  { accounts: [account, account] },
])("invalid demo account envelope %j is ignored", (value) =>
  expect(parseDemoLogins(value)).toEqual([]),
)

test.each([
  ["label", 1],
  ["label", " "],
  ["label", "x".repeat(101)],
  ["username", null],
  ["username", " "],
  ["username", "x".repeat(151)],
  ["password", 3],
  ["password", ""],
  ["password", "x".repeat(257)],
] as const)(
  "invalid %s value does not expose a partial account",
  (field, value) => {
    expect(
      parseDemoLogins({ accounts: [{ ...account, [field]: value }] }),
    ).toEqual([])
  },
)

test("published demo credentials are loaded without sending cookies or following redirects", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(JSON.stringify({ accounts: [account] }), {
        headers: { "Content-Type": "application/json; charset=utf-8" },
      }),
    )
  vi.stubGlobal("fetch", fetch)
  const signal = new AbortController().signal
  expect(await loadDemoLogins(signal)).toEqual([account])
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/demo-access.json", {
    signal,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
  })
})

test.each([
  new Response("{}", { status: 404 }),
  new Response("{}", { headers: { "Content-Type": "text/html" } }),
  new Response("{}"),
  new Response("invalid JSON", {
    headers: { "Content-Type": "application/json" },
  }),
  new Response("x".repeat(16385), {
    headers: { "Content-Type": "application/json" },
  }),
])("untrusted demo configuration response remains empty", async (response) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response))
  expect(await loadDemoLogins(new AbortController().signal)).toEqual([])
})

test("an aborted or inaccessible demo configuration does not prevent normal sign in", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new DOMException("Aborted", "AbortError")),
  )
  expect(await loadDemoLogins(new AbortController().signal)).toEqual([])
})
