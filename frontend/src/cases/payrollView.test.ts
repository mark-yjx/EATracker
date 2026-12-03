import { expect, test } from "vitest"
import {
  calendarOffset,
  configurationChanges,
  currentCycle,
  cycleState,
} from "./payrollView.ts"
import type { Cycle } from "../api/payroll.ts"
import { insightLink } from "./InsightsPage.tsx"
import { parseView } from "./workspaceList.ts"
import { listQuery } from "../api/workspaceList.ts"
const cycle: Cycle = {
  id: "current",
  version: 1,
  label: "Fortnight",
  period_start: "2026-10-01",
  period_end: "2026-10-14",
  cutoff: "2026-10-13",
  pay_date: "2026-10-16",
  source: "Approved calendar",
  active: true,
}
test("current cycle excludes inactive and completed dates, including on pay day", () => {
  expect(
    currentCycle(
      [{ ...cycle, id: "inactive", active: false }, cycle],
      "2026-10-16",
    )?.id,
  ).toBe("current")
  expect(currentCycle([cycle], "2026-10-17")).toBeUndefined()
  expect(cycleState({ ...cycle, active: false }, "2026-10-01", cycle.id)).toBe(
    "Inactive",
  )
  expect(calendarOffset("2026-10-06", -3)).toBe("2026-10-03")
})
test("configuration history presents actual field changes and preserves configured zero", () => {
  const changes = configurationChanges({
    before_values: {
      warning_days: null,
      version: 1,
      active: true,
      label: "Unchanged",
    },
    after_values: {
      warning_days: 0,
      version: 2,
      active: false,
      label: "Unchanged",
    },
  })
  expect(changes).toEqual([
    {
      key: "warning_days",
      label: "Advance reminder",
      before: "Not configured",
      after: "0 calendar days",
    },
    {
      key: "active",
      label: "Active cycle",
      before: "Active",
      after: "Inactive",
    },
  ])
})
test("Insights links survive URL parsing and use the same server filters", () => {
  const id = "c01e0000-0000-4000-8000-000000000001"
  const view = parseView(
    insightLink(id, {
      owner: id,
      age: "31+",
      due: "overdue",
      reason: "blocked",
    }).slice(1),
  )
  const query = listQuery(view)
  expect(query.get("active_only")).toBe("true")
  expect(query.get("cycle_id")).toBe(id)
  expect(query.get("owner_user_id")).toBe(id)
  expect(query.get("age_bucket")).toBe("31+")
  expect(query.get("action_status")).toBe("overdue")
  expect(query.get("kind")).toBe("blocked")
})

test("configuration history renders text and numeric values and singular reminders without losing content", () => {
  expect(
    configurationChanges({
      before_values: { label: "Prior cycle", warning_days: 2 },
      after_values: { label: "New cycle", warning_days: 1 },
    }),
  ).toEqual([
    {
      key: "label",
      label: "Cycle name",
      before: "Prior cycle",
      after: "New cycle",
    },
    {
      key: "warning_days",
      label: "Advance reminder",
      before: "2 calendar days",
      after: "1 calendar day",
    },
  ])
})
