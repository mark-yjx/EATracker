// @vitest-environment jsdom
import { fillNote } from "../test/noteField.ts"
import { afterEach, expect, test, vi } from "vitest"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import CaseSteps from "./CaseSteps.tsx"
import {
  buildChecklist,
  type PaymentFact,
  type Checklist,
} from "./checklist.ts"
import type { Workflow } from "./useCaseActions.ts"
import { caseRecord } from "../test/fixtures.ts"

afterEach(cleanup)
const saved = {
  approved_hours: "8.00",
  agreed_rate: "100.00",
  work_start_date: "2026-10-16",
  work_end_date: "2026-10-17",
}
const flow = (perform = vi.fn()) =>
  ({ perform, busy: false, uncertain: false, error: "" }) as unknown as Workflow
const list = (missing: string[]) =>
  buildChecklist({
    stage: "Requested",
    allowedNext: ["Approved"],
    blockers: { count: 0, first: null, more: 0 },
    missing,
    inputsSummary: "8 hrs",
    calculation: missing.length
      ? null
      : { inputs: saved, validation: { status: "valid" }, aboveEa: "$440.00" },
    saved,
    payroll: { state: "ready", cycle: null },
    payment: { state: "none" },
  })

test("a payment-review draft survives late evidence advancing the current checklist step", async () => {
  const user = userEvent.setup()
  const paymentList = (payment: PaymentFact) =>
    buildChecklist({
      stage: "Payroll Processing",
      allowedNext: ["Paid"],
      blockers: { count: 0, first: null, more: 0 },
      missing: [],
      inputsSummary: "",
      calculation: null,
      saved,
      payroll: { state: "ready", cycle: null },
      payment,
    })
  const props = {
    record: caseRecord(5),
    flow: flow(),
    locked: false,
    onUnlock: vi.fn(),
    section: () => (
      <textarea aria-label="Investigation draft" defaultValue="" />
    ),
    skipping: false,
    onSkip: vi.fn(),
  }
  const view = render(
    <CaseSteps {...props} list={paymentList({ state: "loading" })} />,
  )
  await user.type(
    screen.getByLabelText("Investigation draft"),
    "Keep the explanation and evidence",
  )
  view.rerender(
    <CaseSteps
      {...props}
      list={paymentList({
        state: "ready",
        summary: "$10 below expected",
        settled: false,
      })}
    />,
  )
  expect(
    (screen.getByLabelText("Investigation draft") as HTMLTextAreaElement).value,
  ).toBe("Keep the explanation and evidence")
})

test("the move waits for earlier steps; skipping asks for a reason that goes into the move", async () => {
  const user = userEvent.setup()
  const perform = vi.fn()
  const view = render(
    <CaseSteps
      list={list(["hours"])}
      record={caseRecord(5)}
      flow={flow(perform)}
      locked={false}
      onUnlock={vi.fn()}
      section={() => <p>Details here</p>}
      skipping={false}
      onSkip={vi.fn()}
    />,
  )
  expect(screen.getByText("Details here")).toBeTruthy()
  expect(
    (screen.getByRole("button", {
      name: "Move to Approved",
    }) as HTMLButtonElement).disabled,
  ).toBe(true)
  expect(
    screen.getByText("Finish “Add hours, rate and work dates” first."),
  ).toBeTruthy()

  view.rerender(
    <CaseSteps
      list={list(["hours"])}
      record={caseRecord(5)}
      flow={flow(perform)}
      locked={false}
      onUnlock={vi.fn()}
      section={() => <p>Details here</p>}
      skipping
      onSkip={vi.fn()}
    />,
  )
  await user.click(screen.getByRole("button", { name: "Move to Approved" }))
  expect(perform).not.toHaveBeenCalled()
  expect(screen.getByText("Say where this evidence comes from.")).toBeTruthy()
  expect(
    screen.getByText("Say why the earlier steps are skipped."),
  ).toBeTruthy()
  await user.type(screen.getByLabelText("Evidence source"), "Approver email")
  await fillNote("Reason for skipping", "Hours confirmed by email")
  await user.click(screen.getByRole("button", { name: "Move to Approved" }))
  expect(perform).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "stage",
      stage: "Approved",
      source: "Approver email",
      reason: "Skipped checklist steps: Hours confirmed by email",
    }),
  )
})

test("when every step before it is done, the move is the current step and needs only evidence", async () => {
  const user = userEvent.setup()
  const perform = vi.fn()
  render(
    <CaseSteps
      list={list([])}
      record={caseRecord(5)}
      flow={flow(perform)}
      locked={false}
      onUnlock={vi.fn()}
      section={() => null}
      skipping={false}
      onSkip={vi.fn()}
    />,
  )
  expect(screen.getByText("2 steps done")).toBeTruthy()
  expect(
    screen.queryByLabelText("Reason for skipping", { selector: "textarea" }),
  ).toBeNull()
  await user.type(screen.getByLabelText("Evidence source"), "Approver email")
  await user.click(screen.getByRole("button", { name: "Move to Approved" }))
  expect(perform).toHaveBeenCalledWith(
    expect.objectContaining({
      stage: "Approved",
      source: "Approver email",
      reason: "",
    }),
  )
})

test.each([
  [
    { kind: "waiting", title: "Wait for payroll", detail: "Await the source" },
    "Wait for payroll",
    "Await the source",
  ],
  [{ kind: "waiting", title: "Waiting", detail: "" }, "Waiting", ""],
  [{ kind: "complete" }, "Case complete", "Reconciled. Nothing else to do."],
  [
    { kind: "unknown", stage: "Unexpected" },
    "Check this case",
    "The stage “Unexpected” is not recognised. Review the history before changing anything.",
  ],
] as const)(
  "quiet checklist %s explains why no action is offered",
  (checklist, title, detail) => {
    render(
      <CaseSteps
        list={checklist as Checklist}
        record={caseRecord(5)}
        flow={flow()}
        locked={false}
        onUnlock={vi.fn()}
        section={() => null}
        skipping={false}
        onSkip={vi.fn()}
      />,
    )
    expect(screen.getByRole("heading", { name: title })).toBeTruthy()
    if (detail) expect(screen.getByText(detail)).toBeTruthy()
    expect(screen.queryByRole("button")).toBeNull()
  },
)

test("opening a section and skipping or returning use the parent navigation callbacks", async () => {
  const onOpenSection = vi.fn(),
    onSkip = vi.fn()
  const props = {
    list: list(["hours"]),
    record: caseRecord(5),
    flow: flow(),
    locked: false,
    onUnlock: vi.fn(),
    section: () => null,
    onOpenSection,
    onSkip,
  }
  const view = render(<CaseSteps {...props} skipping={false} />)
  await userEvent.click(screen.getByRole("button", { name: "Open details" }))
  expect(onOpenSection).toHaveBeenCalledWith("details")
  await userEvent.click(screen.getByRole("button", { name: /Skip to/ }))
  expect(onSkip).toHaveBeenCalledWith(true)
  view.rerender(<CaseSteps {...props} skipping />)
  await userEvent.click(
    screen.getByRole("button", { name: "Back to the steps" }),
  )
  expect(onSkip).toHaveBeenLastCalledWith(false)
})

test.each(["Paid", "Reconciled"] as const)(
  "evidenced %s completion links to payment without invoking a legacy stage write",
  async (target) => {
    const onOpenSection = vi.fn(),
      perform = vi.fn()
    const checklist: Checklist = {
      kind: "steps",
      target,
      current: 0,
      ready: true,
      steps: [
        {
          id: "move",
          title: "Finish",
          summary: "",
          done: false,
          section: "payment",
        },
      ],
    }
    render(
      <CaseSteps
        list={checklist}
        record={caseRecord(5)}
        flow={flow(perform)}
        locked={false}
        onUnlock={vi.fn()}
        section={() => null}
        onOpenSection={onOpenSection}
        skipping={false}
        onSkip={vi.fn()}
      />,
    )
    await userEvent.click(
      screen.getByRole("button", { name: "Open payment & evidence" }),
    )
    expect(onOpenSection).toHaveBeenCalledWith("payment")
    expect(perform).not.toHaveBeenCalled()
  },
)

test("locked completed prerequisites offer unlocking and preserve the saved flow error when unlocked", async () => {
  const onUnlock = vi.fn(),
    perform = vi.fn()
  const props = {
    list: list([]),
    record: caseRecord(5),
    flow: { ...flow(perform), error: "Previous request failed" },
    onUnlock,
    section: () => null,
    skipping: false,
    onSkip: vi.fn(),
  }
  const view = render(<CaseSteps {...props} locked />)
  await userEvent.click(screen.getByRole("button"))
  expect(onUnlock).toHaveBeenCalledOnce()
  view.rerender(<CaseSteps {...props} locked={false} />)
  expect(screen.getByRole("alert").textContent).toBe("Previous request failed")
  await userEvent.type(
    screen.getByLabelText("Evidence source"),
    "Approved email",
  )
  await userEvent.type(screen.getByLabelText("Reference"), "REF-1")
  await fillNote("Note", "Verified evidence")
  await userEvent.click(
    screen.getByRole("button", { name: "Move to Approved" }),
  )
  expect(perform).toHaveBeenCalledWith(
    expect.objectContaining({ reference: "REF-1", note: "Verified evidence" }),
  )
})
