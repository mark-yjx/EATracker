import assert from "node:assert/strict"
import { afterEach, beforeEach, test, vi } from "vitest"
import { listQuery } from "../api/workspaceList.ts"
import {
  differenceView,
  dueView,
  priorityLabel,
  pageLabel,
  loadSavedView,
  saveView,
  dueText,
  emptyView,
  hasViewInAddress,
  initials,
  parseView,
  reasonChips,
  reasonTags,
  stageStep,
  viewSearch,
} from "./workspaceList.ts"

beforeEach(() => {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    ...new Intl.DateTimeFormat().resolvedOptions(),
    timeZone: "Australia/Sydney",
  })
})
afterEach(() => vi.restoreAllMocks())

test("reason chips follow the agreed order and hide empty reasons", () => {
  const chips = reasonChips({
    missing_information: 2,
    blocked: 3,
    inactive_owner: 0,
    payroll_risk: 5,
    action_due: 6,
  })
  assert.deepEqual(
    chips.map((chip) => chip.code),
    ["blocked", "payroll_risk", "action_due", "missing_information"],
  )
  assert.deepEqual(
    chips.map((chip) => chip.severity),
    ["critical", "time", "time", "review"],
  )
})

test("row tags are one per kind, most serious first, with the rest as +N", () => {
  const tags = reasonTags({
    reasons: [
      { code: "payment_review", text: "a" },
      { code: "payment_review", text: "b" },
      { code: "action_due", text: "c" },
      { code: "finance_follow_up", text: "d" },
      { code: "payroll_risk", text: "e" },
    ],
  })
  assert.deepEqual(
    tags.shown.map((tag) => tag.label),
    ["Payroll deadline", "Action due"],
  )
  assert.equal(tags.more, 2)
})

test("the page address round-trips and rejects unknown values", () => {
  const view = {
    ...emptyView,
    q: " sustain ",
    stage: "Approved",
    reason: "blocked" as const,
    show: "attention" as const,
    sort: "deadline" as const,
    page: 2,
  }
  const search = viewSearch(view)
  assert.equal(
    search,
    "?view=workspace&q=sustain&stage=Approved&reason=blocked&sort=deadline&page=2",
  )
  assert.deepEqual(parseView(search), { ...view, q: "sustain" })
  assert.equal(viewSearch(emptyView), "?view=workspace")
  assert.deepEqual(
    parseView("?stage=Nope&sort=owner&reason=x&page=-1&show=maybe&owner=bob"),
    emptyView,
  )
  assert.equal(hasViewInAddress("?view=workspace"), false)
  assert.equal(hasViewInAddress("?view=workspace&sort=stage"), true)
})

test("the server query asks for every Case unless only attention is wanted", () => {
  const all = listQuery({ ...emptyView, show: "all", page: 3 })
  assert.equal(all.get("include"), "all")
  assert.equal(all.get("sort"), "attention")
  assert.equal(all.get("offset"), "40")
  assert.equal(all.has("kind"), false)
  const some = listQuery({
    ...emptyView,
    show: "attention",
    reason: "payroll_risk",
    owner: "8780fc40-453c-45c2-a824-281aab82ef5f",
  })
  assert.equal(some.get("include"), "attention")
  assert.equal(some.get("kind"), "payroll_risk")
  assert.equal(
    some.get("owner_user_id"),
    "8780fc40-453c-45c2-a824-281aab82ef5f",
  )
})

test("deadlines read in Sydney days from the server due state", () => {
  assert.deepEqual(
    dueText(
      { next_action_deadline: "2026-10-19", next_action_due_state: "overdue" },
      "2026-10-22",
    ),
    { text: "Overdue by 3 days", urgent: true },
  )
  assert.deepEqual(
    dueText(
      { next_action_deadline: "2026-10-21", next_action_due_state: "overdue" },
      "2026-10-22",
    ),
    { text: "Overdue by 1 day", urgent: true },
  )
  assert.deepEqual(
    dueText(
      {
        next_action_deadline: "2026-10-22",
        next_action_due_state: "due_today",
      },
      "2026-10-22",
    ),
    { text: "Due today", urgent: true },
  )
  assert.deepEqual(
    dueText(
      { next_action_deadline: "2026-10-24", next_action_due_state: "due" },
      "2026-10-22",
    ),
    { text: "Due 24 Oct", urgent: false },
  )
  assert.equal(
    dueText(
      { next_action_deadline: null, next_action_due_state: null },
      "2026-10-22",
    ),
    null,
  )
})

test("local deadline display does not reinterpret a Sydney due-today filter", () => {
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    ...new Intl.DateTimeFormat().resolvedOptions(),
    timeZone: "America/Los_Angeles",
  })
  assert.deepEqual(
    dueText(
      {
        next_action_deadline: "2026-10-23T03:00:00Z",
        next_action_due_state: "due_today",
      },
      "2026-10-23",
    ),
    { text: "Due today (Sydney) · 22 Oct 2026, 20:00", urgent: true },
  )
  assert.deepEqual(
    dueText(
      {
        next_action_deadline: "2026-10-23",
        next_action_due_state: "due_today",
      },
      "2026-10-23",
    ),
    { text: "Due today (Sydney)", urgent: true },
  )
})

test("stage steps and initials", () => {
  assert.equal(stageStep("Payroll Processing"), "4/6")
  assert.equal(stageStep("On hold"), null)
  assert.equal(initials("Demo Operations"), "DO")
  assert.equal(initials(null), "?")
})

test("new workspace starts with attention and an explicit All cases view survives a link round trip", () => {
  assert.equal(parseView("").show, "attention")
  assert.equal(listQuery(emptyView).get("include"), "attention")
  const all = { ...emptyView, show: "all" as const }
  assert.equal(viewSearch(all), "?view=workspace&show=all")
  assert.equal(parseView(viewSearch(all)).show, "all")
})

test("server priority labels, missing page counts and blank names remain explicit", () => {
  assert.equal(priorityLabel({ deadline_priority: "overdue" }), "Overdue")
  assert.equal(
    priorityLabel({ deadline_priority: "due_soon" }),
    "Due within 3 days",
  )
  assert.equal(priorityLabel({ deadline_priority: "due_today" }), "Due today")
  assert.equal(priorityLabel({ deadline_priority: null }), null)
  assert.equal(pageLabel({ items: [], total: 0, offset: 0 }), "0 cases")
  assert.equal(initials("   "), "?")
})

test("saved workspace filters migrate legacy views and tolerate unavailable storage", () => {
  const store = new Map<string, string>()
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  })
  assert.equal(loadSavedView("user"), null)
  saveView("user", { ...emptyView, stage: "Approved" })
  assert.equal(loadSavedView("user")?.stage, "Approved")
  store.set("donut.workspace.user", JSON.stringify({ search: "?stage=Paid" }))
  assert.equal(loadSavedView("user")?.show, "all")
  store.set(
    "donut.workspace.user",
    JSON.stringify({ search: "?show=attention" }),
  )
  assert.equal(loadSavedView("user")?.show, "attention")
  store.set("donut.workspace.user", "{bad")
  assert.equal(loadSavedView("user"), null)
  vi.stubGlobal("sessionStorage", {
    getItem: () => {
      throw new Error("Blocked")
    },
    setItem: () => {
      throw new Error("Blocked")
    },
  })
  assert.equal(loadSavedView("user"), null)
  assert.doesNotThrow(() => saveView("user", emptyView))
})

test("difference cells distinguish signed values, unpaid expectations and unestablished comparisons", () => {
  const money = (
    value: { amount: string; currency: string },
    signed?: boolean,
  ) => `${signed ? "signed:" : ""}${value.amount}`
  const assessment = (
    variance: string | null,
    expected: boolean,
    actual: boolean,
  ) =>
    ({
      payment_assessment: {
        variance:
          variance === null ? null : { amount: variance, currency: "AUD" },
        expected: expected ? { amount: "100.00", currency: "AUD" } : null,
        actual: actual ? { amount: "90.00", currency: "AUD" } : null,
      },
    }) as Parameters<typeof differenceView>[0]
  assert.deepEqual(differenceView(assessment("0.00", true, true), money), {
    text: "Amounts match",
    tone: "ok",
  })
  assert.deepEqual(differenceView(assessment(null, false, true), money), {
    text: "90.00", note: "Actual · expected unverified", tone: "muted",
  })
  const stale = assessment(null, false, false)
  stale.payment_assessment!.freshness = "stale"
  assert.equal(differenceView(stale, money).text, "Comparison out of date")
  assert.deepEqual(differenceView(assessment("-10.00", true, true), money), {
    text: "signed:-10.00",
    note: "vs expected",
    tone: "neg",
  })
  assert.deepEqual(differenceView(assessment("10.00", true, true), money), {
    text: "signed:10.00",
    note: "vs expected",
    tone: "pos",
  })
  assert.deepEqual(differenceView(assessment(null, true, false), money), {
    text: "100.00",
    note: "Expected · actual unverified",
    tone: "muted",
  })
  assert.equal(
    differenceView(assessment("invalid", true, true), money).text,
    "Not compared",
  )
  assert.equal(
    differenceView(assessment(null, false, false), money).text,
    "No verified comparison",
  )
  assert.equal(
    differenceView({ payment_assessment: undefined }, money).text,
    "No verified comparison",
  )
})

test("deadline display prefers the sourced action or server priority and keeps missing values explicit", () => {
  const row = {
    next_action_deadline: null,
    next_action_due_state: null,
    deadline_priority: null,
    deadline: null,
    deadline_label: null,
  }
  assert.deepEqual(dueView(row, "2026-11-13"), {
    text: "No deadline",
    urgent: false,
    none: true,
  })
  assert.deepEqual(
    dueView({ ...row, deadline_priority: "overdue" }, "2026-11-13"),
    { text: "Overdue", note: undefined, urgent: true },
  )
  assert.deepEqual(dueView({ ...row, deadline: "2026-11-20" }, "2026-11-13"), {
    text: "20 Nov 2026",
    note: "Deadline",
    urgent: false,
  })
  assert.equal(
    dueView(
      { ...row, deadline: "2026-11-20", deadline_label: "Payroll cutoff" },
      "2026-11-13",
    ).note,
    "Payroll cutoff",
  )
  assert.equal(
    dueView(
      {
        ...row,
        next_action_deadline: "2026-11-20",
        next_action_due_state: "due",
        deadline: "2026-11-20",
        deadline_label: "Next action",
      },
      "2026-11-13",
    ).note,
    "Next action",
  )
})
