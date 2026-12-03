// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, test } from "vitest"
import SourceContextFields, {
  emptyContext,
  contextProblem,
  toSourceContext,
  type ContextDraft,
} from "./SourceContextFields.tsx"
afterEach(cleanup)
function Editor({ fields }: { fields?: keyof ContextDraft[] }) {
  const [draft, setDraft] = useState(emptyContext)
  return (
    <>
      <SourceContextFields draft={draft} onChange={setDraft} fields={fields} />
      <output>{JSON.stringify(draft)}</output>
    </>
  )
}
test("source review edits every declared field while retaining exact date and money context", () => {
  const { container } = render(<Editor />)
  for (const [label, value] of [
    ["Source name", "  Payroll  "],
    ["Source context (ledger or export)", " November export "],
    ["Source kind", "synthetic"],
    ["Amount basis", "above_ea_supplement"],
    ["Coverage", "complete"],
    ["Currency (optional)", "AUD"],
    ["Period start (DD/MM/YYYY)", "01/11/2026"],
    ["Period end (DD/MM/YYYY)", "14/11/2026"],
    ["Coverage cutoff (your timezone)", "2026-11-14T12:30"],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const draft = JSON.parse(
    container.querySelector("output")!.textContent!,
  ) as ContextDraft
  expect(contextProblem(draft)).toBeNull()
  expect(toSourceContext(draft)).toMatchObject({
    source_name: "Payroll",
    source_context: "November export",
    source_kind: "synthetic",
    amount_basis: "above_ea_supplement",
    coverage_status: "complete",
    currency: "AUD",
    period_start: "2026-11-01",
    period_end: "2026-11-14",
    cutoff_at: new Date("2026-11-14T12:30").toISOString(),
  })
})
test("limited context editors expose only the requested fields", () => {
  render(<Editor fields={["source_name"]} />)
  expect(screen.getByLabelText("Source name")).toBeTruthy()
  expect(screen.queryByLabelText("Currency (optional)")).toBeNull()
  expect(screen.queryByLabelText("Amount basis")).toBeNull()
})
test.each([
  [{ source_name: "" }, "source name"],
  [{ source_context: " " }, "source name"],
  [{ cutoff_at: "invalid" }, "valid coverage cutoff"],
  [{ period_start: "14/11/2026" }, "DD/MM/YYYY"],
  [{ period_end: "14/11/2026" }, "DD/MM/YYYY"],
  [{ period_start: "2026-11-15", period_end: "2026-11-14" }, "on or after"],
  [{ coverage_status: "complete" }, "Complete coverage requires"],
  [
    { coverage_status: "complete", period_start: "2026-11-01" },
    "Complete coverage requires",
  ],
  [
    {
      coverage_status: "complete",
      period_start: "2026-11-01",
      period_end: "2026-11-14",
    },
    "Complete coverage requires",
  ],
] as [Partial<ContextDraft>, string][])(
  "invalid source context %j retains an actionable explanation",
  (patch, message) => {
    expect(
      contextProblem({
        ...emptyContext,
        source_name: "Payroll",
        source_context: "Ledger",
        ...patch,
      }),
    ).toContain(message)
  },
)
test("unknown source fields remain null rather than invented coverage or currency", () => {
  expect(
    contextProblem({
      ...emptyContext,
      source_name: "Payroll",
      source_context: "Ledger",
    }),
  ).toBeNull()
  expect(toSourceContext(emptyContext)).toMatchObject({
    currency: null,
    period_start: null,
    period_end: null,
    cutoff_at: null,
    coverage_status: "unknown",
    amount_basis: "unknown",
  })
})
