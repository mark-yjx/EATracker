// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import AllocationCasePicker from "./AllocationCasePicker.tsx"
import { sampleWorkspace } from "./workflowFixtures.ts"

afterEach(cleanup)

test("current Case comes first; filtering never selects a Case or submits the form", async () => {
  const choose = vi.fn(),
    submit = vi.fn((event) => event.preventDefault())
  const candidates = sampleWorkspace().candidates
  render(
    <form onSubmit={submit}>
      <AllocationCasePicker
        label="Case 1"
        value={0}
        currentCaseId={candidates[0].case_id}
        candidates={candidates}
        allocatedCaseIds={[candidates[1].case_id]}
        onChange={choose}
      />
    </form>,
  )
  const user = userEvent.setup()
  const trigger = screen.getByRole("button", { name: "Case 1 Select a Case" })
  await user.click(trigger)
  const panel = screen.getByRole("region", { name: "Choose Case 1" })
  expect(within(panel).getAllByRole("button")[0].textContent).toContain(
    candidates[0].subject,
  )
  await user.type(screen.getByRole("searchbox"), "no matching case{Enter}")
  expect(screen.getByText(/No cases match/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  expect(choose).not.toHaveBeenCalled()
  await user.clear(screen.getByRole("searchbox"))
  await user.selectOptions(screen.getByLabelText("Filter cases"), "allocated")
  expect(within(panel).getAllByRole("button")).toHaveLength(2)
  await user.click(within(panel).getAllByRole("button")[0])
  expect(choose).toHaveBeenCalledExactlyOnceWith(candidates[1].case_id)
  expect(document.activeElement).toBe(trigger)
  expect(screen.queryByRole("region", { name: "Choose Case 1" })).toBeNull()
})

test("Escape closes the picker and restores keyboard focus without selecting", async () => {
  const choose = vi.fn(),
    user = userEvent.setup()
  render(
    <AllocationCasePicker
      label="Case 1"
      value={0}
      candidates={sampleWorkspace().candidates}
      allocatedCaseIds={[]}
      onChange={choose}
    />,
  )
  const trigger = screen.getByRole("button", { name: "Case 1 Select a Case" })
  await user.click(trigger)
  expect(document.activeElement).toBe(screen.getByRole("searchbox"))
  await user.keyboard("{Escape}")
  expect(document.activeElement).toBe(trigger)
  expect(choose).not.toHaveBeenCalled()
})

test("compact picker traps keyboard focus within available choices and current filter never changes a selection", () => {
  const choose = vi.fn()
  render(
    <AllocationCasePicker
      label="Case 1"
      compact
      value={2}
      currentCaseId={1}
      candidates={sampleWorkspace().candidates}
      allocatedCaseIds={[2]}
      onChange={choose}
    />,
  )
  const trigger = screen.getByRole("button", { name: /Case 1 #2/ })
  fireEvent.click(trigger)
  const first = screen.getByRole("searchbox"),
    last = screen.getByRole("button", { name: "Close case picker" })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: "Tab", shiftKey: true })
  expect(document.activeElement).toBe(last)
  fireEvent.keyDown(last, { key: "Tab" })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(first, { key: "Tab" })
  fireEvent.change(screen.getByLabelText("Filter cases"), {
    target: { value: "current" },
  })
  expect(screen.getByRole("status").textContent).toBe("1 case")
  expect(screen.getByText("Current page")).toBeTruthy()
  fireEvent.click(last)
  expect(choose).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(trigger)
})
test("unavailable selection stays explicit and reopening resets prior search and filter", () => {
  render(
    <AllocationCasePicker
      label="Case 1"
      compact
      invalid
      describedBy="case-error"
      value={999}
      candidates={sampleWorkspace().candidates}
      allocatedCaseIds={[]}
      onChange={vi.fn()}
    />,
  )
  const trigger = screen.getByRole("button", {
    name: "Case 1 #999 · Case unavailable",
  })
  expect(trigger.getAttribute("aria-invalid")).toBe("true")
  expect(trigger.getAttribute("aria-describedby")).toBe("case-error")
  fireEvent.click(trigger)
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "missing" },
  })
  fireEvent.click(trigger)
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.click(trigger)
  expect(screen.getByRole("searchbox")).toHaveProperty("value", "")
  expect(screen.getByRole("status").textContent).toBe("3 cases")
})
