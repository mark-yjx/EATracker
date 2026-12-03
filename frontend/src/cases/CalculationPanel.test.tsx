// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import CalculationPanel from "./CalculationPanel.tsx"
import type { Calculations } from "./useCaseActions.ts"
import type { Calculation, Rule } from "../api/calculations.ts"
import { caseRecord } from "../test/fixtures.ts"
import { calculationFixture, rule } from "../test/calculationFixture.ts"

let calc: Calculations
let record = caseRecord()
beforeEach(() => {
  record = caseRecord()
  calc = {
    latest: null,
    results: [],
    rules: [],
    selected: null,
    current: undefined,
    error: "",
    busy: false,
    uncertain: false,
    review: false,
    stale: false,
    blocked: false,
    calculate: vi.fn(),
    setSelected: vi.fn(),
    setReview: vi.fn(),
    readLatest: vi.fn(),
    refresh: vi.fn(),
  }
})
afterEach(cleanup)
function mount(
  options: {
    locked?: boolean
    guided?: boolean
    draftInputs?: Calculation["inputs"]
  } = {},
) {
  const onEdit = vi.fn(),
    onUnlock = vi.fn()
  return {
    ...render(
      <CalculationPanel
        record={record}
        calc={calc}
        locked={false}
        onEdit={onEdit}
        onUnlock={onUnlock}
        {...options}
      />,
    ),
    onEdit,
    onUnlock,
  }
}

test("empty calculations distinguish missing inputs from a ready-to-calculate Case", () => {
  const view = mount()
  expect(screen.getByText("Calculate to save the first result.")).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", { name: "Calculate from saved case" }),
  )
  expect(calc.calculate).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole("button", { name: "Refresh calculations" }))
  expect(calc.refresh).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole("button", { name: "Edit details" }))
  expect(view.onEdit).toHaveBeenCalledOnce()
  record.approved_hours = null
  record.agreed_rate = null
  record.work_start_date = null
  record.work_end_date = null
  view.rerender(
    <CalculationPanel
      record={record}
      calc={calc}
      locked={false}
      onEdit={view.onEdit}
      onUnlock={view.onUnlock}
    />,
  )
  expect(
    screen.getByText("Add the hours, agreed rate and work dates to calculate."),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Complete case details" }))
  expect(view.onEdit).toHaveBeenCalledTimes(2)
})

test.each([
  "work_start_date",
  "work_end_date",
  "approved_hours",
  "agreed_rate",
] as const)("a missing %s is explained without inventing a value", (field) => {
  record[field] = null
  mount({ guided: true })
  expect(
    screen.getByRole("button", { name: "Complete case details" }),
  ).toBeTruthy()
  expect(
    screen.queryByRole("combobox", { name: "Calculation version" }),
  ).toBeNull()
})

test("loading, error retry, locked edits and uncertain save remain distinct", () => {
  calc.results = null
  const view = mount({ locked: true })
  expect(screen.getByRole("status").textContent).toBe("Loading calculations…")
  fireEvent.click(screen.getByRole("button", { name: "Go to details" }))
  expect(view.onUnlock).toHaveBeenCalledOnce()
  calc.error = "Service unavailable"
  calc.uncertain = true
  view.rerender(
    <CalculationPanel
      record={record}
      calc={calc}
      locked={false}
      onEdit={vi.fn()}
      onUnlock={vi.fn()}
    />,
  )
  fireEvent.click(screen.getByRole("button", { name: "Retry calculations" }))
  expect(calc.refresh).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole("button", { name: "Check latest" }))
  expect(calc.readLatest).toHaveBeenCalledOnce()
  calc.uncertain = false
  calc.review = true
  view.rerender(
    <CalculationPanel
      record={record}
      calc={calc}
      locked={false}
      onEdit={vi.fn()}
      onUnlock={vi.fn()}
    />,
  )
  fireEvent.click(screen.getByRole("button", { name: "Done" }))
  expect(calc.setReview).toHaveBeenCalledWith(false)
})

test("saved calculations retain exact recorded operands, rounding and a selectable version", () => {
  const result = calculationFixture()
  calc.current = result
  calc.results = [result, { ...result, id: 1 }]
  calc.rules = [rule()]
  mount()
  expect(
    screen.getByRole("region", { name: "Above EA calculation" }).textContent,
  ).toContain("10.00 hrs × $100.00/hr")
  expect(screen.getByText("Rounded from $450.004")).toBeTruthy()
  expect(
    screen.getByText(/Each amount is rounded half up to the nearest cent/),
  ).toBeTruthy()
  expect(screen.queryByText("Inputs changed — recalculate")).toBeNull()
  fireEvent.change(
    screen.getByRole("combobox", { name: "Calculation version" }),
    { target: { value: "1" } },
  )
  expect(calc.setSelected).toHaveBeenCalledWith(1)
})

test.each(["demonstrator", "pending", null] as const)(
  "unconfirmed rule %s remains visibly qualified",
  (status) => {
    const result = calculationFixture()
    result.rule = rule(status)
    calc.current = result
    calc.results = [result]
    calc.rules = [rule(status)]
    mount({ guided: true })
    expect(
      screen.getAllByText(/Not confirmed for business use/).length,
    ).toBeGreaterThan(0)
    expect(
      screen.queryByRole("combobox", { name: "Calculation version" }),
    ).toBeNull()
  },
)

test.each([
  ["half_even", 3, "rounded half to even to 3 decimal places"],
  ["DOWN", 2, "rounded (down) to the nearest cent"],
] as const)(
  "alternative rounding mode %s is displayed with its saved scale",
  (mode, scale, expected) => {
    const result = calculationFixture()
    result.rounding = { mode, scale }
    result.steps = [{ ...result.steps[0], name: "other_amount" }]
    result.rule = null
    result.inputs = {
      approved_hours: null,
      agreed_rate: null,
      work_start_date: null,
      work_end_date: null,
    }
    result.validation = {
      status: "invalid",
      issues: [
        {
          code: "missing",
          field: "approved_hours",
          severity: "error",
          message: "Hours missing",
        },
        {
          code: "date",
          field: "future_field",
          severity: "error",
          message: "Check future field",
        },
        {
          code: "rule",
          field: null,
          severity: "error",
          message: "No matching rule",
        },
      ],
    }
    calc.current = result
    calc.results = [result]
    mount()
    expect(
      screen.getByText(new RegExp(expected.replace(/[()]/g, "\\$&"))),
    ).toBeTruthy()
    expect(screen.getByText("Hours missing (Hours)")).toBeTruthy()
    expect(screen.getByText("Check future field (Future field)")).toBeTruthy()
    expect(
      screen.getByText(
        "No single rule matched the work dates. See the issues above.",
      ),
    ).toBeTruthy()
    expect(screen.getByText("Inputs changed — recalculate")).toBeTruthy()
  },
)

test("unsaved changed input is compared separately from unchanged server inputs", () => {
  const result = calculationFixture()
  calc.current = result
  calc.results = [result]
  mount({ draftInputs: { ...result.inputs, approved_hours: "11.00" } })
  expect(screen.getByText("Inputs changed — recalculate")).toBeTruthy()
})

test("busy calculation disables refresh and presents working status", () => {
  calc.busy = true
  calc.blocked = true
  mount()
  expect(
    screen.getByRole("button", { name: "Working…" }).matches(":disabled"),
  ).toBe(true)
  expect(
    screen
      .getByRole("button", { name: "Refresh calculations" })
      .matches(":disabled"),
  ).toBe(true)
})
