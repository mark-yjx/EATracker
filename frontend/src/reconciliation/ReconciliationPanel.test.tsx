// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import ReconciliationPanel from "./ReconciliationPanel.tsx"
import { reconciliation } from "../test/fixtures.ts"
import { reviewState, reviewScenarios } from "./reviewFixtures.ts"
import type { ReconciliationSnapshot } from "./view.ts"
afterEach(cleanup)

test.each(reviewScenarios)(
  "comparison panel explains the %s scenario without altering the result",
  (scenario) => {
    const onRefresh = vi.fn(),
      state = reviewState(scenario)
    render(<ReconciliationPanel state={state} onRefresh={onRefresh} />)
    const button = screen.getByRole("button", { name: "Refresh comparison" })
    expect(button.matches(":disabled")).toBe(state.kind === "loading")
    if (state.kind !== "loading") {
      fireEvent.click(button)
      expect(onRefresh).toHaveBeenCalledOnce()
    }
    if (state.kind === "stale")
      expect(
        screen.getByRole("heading", {
          name: "Earlier result — refresh before reviewing",
        }),
      ).toBeTruthy()
    if (state.kind === "ready")
      expect(screen.getByText("Comparison basis & recorded run")).toBeTruthy()
  },
)

test("missing basis, sources and provenance remain explicit even when the server labels the comparison equal", () => {
  const snapshot = reconciliation(12, "equal").snapshot!
  snapshot.expected = {
    amount: null,
    basis: null,
    calculation_version: null,
    rule_version: null,
  }
  snapshot.actual = { amount: null, basis: null, source: null }
  snapshot.coverage = {
    status: "unknown",
    period: null,
    cutoff: null,
    explanation: "Coverage absent",
  }
  snapshot.comparison.rule_version = null
  snapshot.comparison.tolerance = null
  snapshot.sources = []
  snapshot.findings = []
  render(<ReconciliationPanel state={{ kind: "ready", snapshot }} />)
  expect(
    screen.getByRole("heading", { name: "Comparison not available" }),
  ).toBeTruthy()
  for (const text of [
    "Payment basis not confirmed",
    "No saved calculation",
    "No actual-payment source supplied",
    "Coverage unknown",
    "No findings in this result.",
    "No source rows are attached to this result.",
    "Not confirmed",
  ])
    expect(screen.getByText(text)).toBeTruthy()
  expect(screen.queryByText("Amounts match")).toBeNull()
})

test("reviewed, blocking and informational findings retain their sources and original amounts", () => {
  const snapshot = reconciliation().snapshot!
  snapshot.difference_reviewed = true
  snapshot.findings = [
    {
      id: "reviewed",
      title: "Reviewed difference",
      explanation: "Amount kept",
      blocking: true,
      state: "reviewed",
      source_row_ids: ["source-1"],
    },
    {
      id: "blocking",
      title: "Open issue",
      explanation: "Check evidence",
      blocking: true,
      state: "open",
      source_row_ids: [],
    },
    {
      id: "info",
      title: "Information",
      explanation: "Original reference",
      blocking: false,
      state: "open",
      source_row_ids: [],
    },
  ]
  render(<ReconciliationPanel state={{ kind: "ready", snapshot }} />)
  expect(
    screen.getByText("Difference approved by Supervisor · Amount retained"),
  ).toBeTruthy()
  expect(screen.getByText("Reviewed · finding retained")).toBeTruthy()
  expect(screen.getByText("Needs follow-up")).toBeTruthy()
  expect(screen.getByText("Review needed")).toBeTruthy()
  expect(screen.getByText("Source rows: source-1")).toBeTruthy()
  expect(screen.getByText("2 open")).toBeTruthy()
  expect(screen.getByText("−$10.00")).toBeTruthy()
})

test("source inspection distinguishes included, candidate and excluded rows without counting candidates", () => {
  const snapshot = reconciliation().snapshot!
  const row: ReconciliationSnapshot["sources"][number] = {
    id: "included-1",
    source: "Ledger",
    source_row: "1",
    reference: "PAY-1",
    paid_on: "2026-11-13",
    amount: { amount: "100", currency: "AUD" },
    allocation: "included",
    explanation: "Assigned",
  }
  snapshot.sources = [
    row,
    { ...row, id: "included-2" },
    { ...row, id: "candidate", allocation: "candidate", paid_on: null },
    { ...row, id: "excluded", allocation: "excluded", amount: null },
  ]
  render(<ReconciliationPanel state={{ kind: "ready", snapshot }} />)
  expect(screen.getByText(/2 included rows/)).toBeTruthy()
  fireEvent.click(screen.getByText("Inspect source payment rows"))
  const details = document.querySelector(
    ".reconciliation-sources",
  ) as HTMLElement
  expect(within(details).getByText("Candidate — not counted")).toBeTruthy()
  expect(within(details).getByText("Excluded — not counted")).toBeTruthy()
  expect(within(details).getByText("Not supplied")).toBeTruthy()
  expect(within(details).getByText("Not available")).toBeTruthy()
})
