// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import { useState } from "react"
import PayrollPage from "./PayrollPage.tsx"
const state = vi.hoisted(() => ({ scope: "team-a" }))
vi.mock("../reconciliation/useReconciliation.ts", () => ({
  useReviewScope: () => state.scope,
}))
vi.mock("./PayrollCalendar.tsx", () => ({
  default: ({ onChange }: { onChange: () => void }) => {
    const [changed, setChanged] = useState(false)
    return (
      <button
        onClick={() => {
          onChange()
          setChanged(true)
        }}
      >
        {changed ? "Changed" : "Calendar"}
      </button>
    )
  },
}))
afterEach(cleanup)
test("payroll owns the page title and resets calendar state when review access changes", () => {
  const view = render(<PayrollPage />)
  expect(document.title).toContain("Payroll")
  fireEvent.click(screen.getByRole("button", { name: "Calendar" }))
  expect(screen.getByRole("button", { name: "Changed" })).toBeTruthy()
  state.scope = "team-b"
  view.rerender(<PayrollPage />)
  expect(screen.getByRole("button", { name: "Calendar" })).toBeTruthy()
})
