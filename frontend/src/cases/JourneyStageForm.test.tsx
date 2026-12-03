// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest"
import { useState } from "react"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import JourneyStageForm from "./JourneyStageForm.tsx"
import { fillNote } from "../test/noteField.ts"
import { blankWorkflow, type WorkflowDraft } from "./workflowDrafts.ts"
import type { Workflow } from "./useCaseActions.ts"
import type { CaseRecord } from "../api/caseDetails.ts"

afterEach(cleanup)

function Harness({
  perform,
  onFollowUp,
  target = "Payroll Processing",
}: {
  perform: Workflow["perform"]
  onFollowUp?: () => void
  target?: "Approved" | "Submitted to HR" | "Payroll Processing"
}) {
  const [draft, setDraft] = useState<WorkflowDraft>(blankWorkflow(1))
  const flow = {
    draft,
    update: (patch: Partial<WorkflowDraft>) =>
      setDraft((previous) => ({ ...previous, ...patch })),
    perform,
    busy: false,
    uncertain: false,
    review: false,
    stale: false,
    error: "",
    keepDraft: () => {},
    reset: () => {},
    readLatest: async () => {},
  } as unknown as Workflow
  const record = {
    id: 1,
    stage:
      target === "Approved"
        ? "Requested"
        : target === "Submitted to HR"
          ? "Approved"
          : "Submitted to HR",
    version: 1,
    allowed_next_stages: [target],
  } as unknown as CaseRecord
  return (
    <JourneyStageForm
      record={record}
      target={target}
      flow={flow}
      locked={false}
      onFollowUp={onFollowUp}
      workspaceHref="/?view=workspace"
    />
  )
}

test("asks the business question first and chooses nothing for the user", async () => {
  const perform = vi.fn()
  render(<Harness perform={perform} />)
  expect(
    screen
      .getAllByRole("radio")
      .every((radio) => !(radio as HTMLInputElement).checked),
  ).toBe(true)
  expect(screen.queryByText("Evidence source")).toBeNull()
  await userEvent.click(
    screen.getByRole("button", { name: "Save processing confirmation" }),
  )
  expect(
    screen.getByText("Choose whether Payroll has confirmed processing."),
  ).toBeTruthy()
  expect(perform).not.toHaveBeenCalled()
})

test("still waiting keeps the stage, saves nothing and offers a follow-up", async () => {
  const perform = vi.fn(),
    onFollowUp = vi.fn()
  render(<Harness perform={perform} onFollowUp={onFollowUp} />)
  await userEvent.click(
    screen.getByRole("radio", { name: "Not yet — still waiting" }),
  )
  expect(screen.getByRole("status").textContent).toContain(
    "The Case stays at Submitted to HR",
  )
  expect(
    screen.queryByRole("button", { name: "Save processing confirmation" }),
  ).toBeNull()
  await userEvent.click(
    screen.getByRole("button", { name: "Record a follow-up" }),
  )
  expect(onFollowUp).toHaveBeenCalledTimes(1)
  expect(
    screen
      .getByRole("link", { name: "Back to workspace" })
      .getAttribute("href"),
  ).toBe("/?view=workspace")
  expect(perform).not.toHaveBeenCalled()
})

test("a method shows only its inputs, keeps them when switching and saves them in the outcome fields", async () => {
  const perform = vi.fn()
  render(<Harness perform={perform} />)
  await userEvent.click(
    screen.getByRole("radio", { name: /^Yes, confirmation received/ }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Save processing confirmation" }),
  )
  expect(screen.getByText("Choose how processing was confirmed.")).toBeTruthy()
  await userEvent.click(
    screen.getByRole("radio", { name: "HR or Payroll system status" }),
  )
  expect(
    screen.queryByRole("textbox", { name: "Message link or details" }),
  ).toBeNull()
  await userEvent.click(
    screen.getByRole("button", { name: "Save processing confirmation" }),
  )
  expect(screen.getByText("Add the record number or link.")).toBeTruthy()
  expect(screen.getByText("Add the processing status you saw.")).toBeTruthy()
  await userEvent.type(
    screen.getByRole("textbox", { name: "Record number or link" }),
    "PR-123",
  )
  await userEvent.type(
    screen.getByRole("textbox", { name: "Processing status you saw" }),
    "In progress",
  )
  await userEvent.click(
    screen.getByRole("radio", { name: "Email or message from Payroll" }),
  )
  await userEvent.click(
    screen.getByRole("radio", { name: "HR or Payroll system status" }),
  )
  expect(
    (screen.getByRole("textbox", {
      name: "Record number or link",
    }) as HTMLInputElement).value,
  ).toBe("PR-123")
  await userEvent.click(
    screen.getByRole("button", { name: "Save processing confirmation" }),
  )
  expect(perform).toHaveBeenCalledTimes(1)
  const [sent, options] = perform.mock.calls[0]
  expect({
    stage: sent.stage,
    source: sent.source,
    reference: sent.reference,
    note: sent.note,
  }).toEqual({
    stage: "Payroll Processing",
    source: "HR or Payroll system status",
    reference: "PR-123",
    note: "Processing status you saw: In progress",
  })
  expect(options).toEqual({ saved: "Processing confirmation saved." })
})

test("a long link is not cut to fit the reference limit", async () => {
  const perform = vi.fn()
  render(<Harness perform={perform} />)
  await userEvent.click(
    screen.getByRole("radio", { name: /^Yes, confirmation received/ }),
  )
  await userEvent.click(
    screen.getByRole("radio", { name: "Email or message from Payroll" }),
  )
  const link = `https://mail.example.test/${"x".repeat(140)}`
  fireEvent.change(
    screen.getByRole("textbox", { name: "Message link or details" }),
    { target: { value: link } },
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Save processing confirmation" }),
  )
  expect(
    (screen.getByRole("textbox", {
      name: "Message link or details",
    }) as HTMLInputElement).value,
  ).toBe(link)
  expect(screen.getByText(/Use at most 120 characters/)).toBeTruthy()
  expect(perform).not.toHaveBeenCalled()
})

test("field help opens beside its label without submitting or changing the entered value", async () => {
  const perform = vi.fn()
  render(<Harness perform={perform} />)
  await userEvent.click(
    screen.getByRole("radio", { name: /^Yes, confirmation received/ }),
  )
  await userEvent.click(
    screen.getByRole("radio", { name: "HR or Payroll system status" }),
  )
  const recordHint = "The record in the HR or Payroll system you checked."
  const statusHint =
    "A “received” or “submitted” status does not confirm processing."
  expect(screen.queryByText(recordHint)).toBeNull()
  expect(screen.queryByText(statusHint)).toBeNull()
  const input = screen.getByRole("textbox", { name: "Record number or link" })
  await userEvent.type(input, "PR-123")
  await userEvent.click(
    screen.getByRole("button", { name: "About Record number or link" }),
  )
  expect(
    screen.getByRole("dialog", { name: "Record number or link" }).textContent,
  ).toContain(recordHint)
  await userEvent.keyboard("{Escape}")
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "About Record number or link" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "About Processing status you saw" }),
  )
  expect(
    screen.getByRole("dialog", { name: "Processing status you saw" })
      .textContent,
  ).toContain(statusHint)
  await userEvent.click(screen.getByRole("button", { name: "Close help" }))
  expect((input as HTMLInputElement).value).toBe("PR-123")
  expect(perform).not.toHaveBeenCalled()
})

test.each([
  [
    "Approved",
    "Yes, approval received",
    "Email or message from the approver",
    "Save approval",
  ],
  [
    "Submitted to HR",
    "Yes, it has been submitted",
    "Email or message to HR",
    "Save HR submission",
  ],
  [
    "Payroll Processing",
    "Yes, confirmation received",
    "Email or message from Payroll",
    "Save processing confirmation",
  ],
] as const)(
  "%s retains formatted context in its dialog and submits it only with the stage action",
  async (target, yes, method, submit) => {
    const perform = vi.fn()
    render(<Harness perform={perform} target={target} />)
    await userEvent.click(
      screen.getByRole("radio", { name: new RegExp(`^${yes}`) }),
    )
    await userEvent.click(screen.getByRole("radio", { name: method }))
    await userEvent.type(
      screen.getByRole("textbox", { name: "Message link or details" }),
      "Retained message 42",
    )
    const note = "**Verified**\n\n- Supporting message retained"
    await fillNote("Additional context", note)
    expect(screen.queryByRole("dialog")).toBeNull()
    expect(perform).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole("button", { name: submit }))
    expect(perform).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: target,
        source: method,
        reference: "Retained message 42",
        note,
      }),
      expect.anything(),
    )
  },
)

test("an uncertain confirmation delegates its recovery read and cannot resubmit", async () => {
  const readLatest = vi.fn(),
    perform = vi.fn()
  const flow = {
    draft: { ...blankWorkflow(3), stage: "Payroll Processing" },
    update: vi.fn(),
    readLatest,
    perform,
    busy: false,
    uncertain: true,
    review: false,
    stale: false,
    error: "",
  } as unknown as Workflow
  const record = {
    id: 12,
    stage: "Submitted to HR",
    version: 3,
    allowed_next_stages: ["Payroll Processing"],
  } as unknown as CaseRecord
  render(
    <JourneyStageForm
      record={record}
      target="Payroll Processing"
      flow={flow}
      locked={false}
    />,
  )
  await userEvent.click(screen.getByRole("button", { name: "Check latest" }))
  expect(readLatest).toHaveBeenCalledOnce()
  fireEvent.submit(screen.getByRole("form"))
  expect(perform).not.toHaveBeenCalled()
})
