// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ToastProvider, useToast, type Toast } from "./Toast.tsx"

function Trigger({ toast = { message: "Saved" } }: { toast?: Toast }) {
  const show = useToast()
  return <button onClick={() => show(toast)}>Notify</button>
}
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
const advance = (milliseconds: number) =>
  act(() => {
    vi.advanceTimersByTime(milliseconds)
  })

test.each([
  [{ message: "Saved" }, 5000],
  [{ message: "Completed", variant: "reconciled" }, 7000],
  [
    {
      message: "Saved with next step",
      action: { label: "Continue", run: vi.fn() },
    },
    12000,
  ],
] as [Toast, number][])(
  "toast %j remains for its full lifetime then leaves",
  (toast, lifetime) => {
    render(
      <ToastProvider>
        <Trigger toast={toast} />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByText("Notify"))
    const status = screen.getByRole("status")
    expect(status.textContent).toContain(toast.message)
    advance(lifetime - 1)
    expect(status.classList.contains("is-leaving")).toBe(false)
    advance(1)
    expect(status.classList.contains("is-leaving")).toBe(true)
    advance(180)
    expect(screen.queryByRole("status")).toBeNull()
  },
)

test.each(["pointer", "focus"])(
  "%s interaction pauses dismissal until the user leaves",
  (interaction) => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByText("Notify"))
    const status = screen.getByRole("status")
    if (interaction === "pointer") fireEvent.mouseEnter(status)
    else fireEvent.focus(screen.getByRole("button", { name: "Dismiss" }))
    advance(20000)
    expect(status.classList.contains("is-leaving")).toBe(false)
    if (interaction === "pointer") fireEvent.mouseLeave(status)
    else fireEvent.blur(screen.getByRole("button", { name: "Dismiss" }))
    advance(5000)
    advance(180)
    expect(screen.queryByRole("status")).toBeNull()
  },
)

test("manual dismissal completes the exit animation and an action runs exactly once", () => {
  const run = vi.fn()
  const view = render(
    <ToastProvider>
      <Trigger />
    </ToastProvider>,
  )
  fireEvent.click(screen.getByText("Notify"))
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  advance(180)
  expect(screen.queryByRole("status")).toBeNull()
  view.rerender(
    <ToastProvider>
      <Trigger
        toast={{ message: "Next step", action: { label: "Continue", run } }}
      />
    </ToastProvider>,
  )
  fireEvent.click(screen.getByText("Notify"))
  fireEvent.click(screen.getByRole("button", { name: "Continue" }))
  expect(run).toHaveBeenCalledOnce()
  expect(screen.queryByRole("status")).toBeNull()
})

test("only the latest three notices are kept and unmount clears scheduled callbacks", () => {
  const view = render(
    <ToastProvider>
      <Trigger />
    </ToastProvider>,
  )
  for (const message of ["first", "second", "third", "fourth"]) {
    view.rerender(
      <ToastProvider>
        <Trigger toast={{ message }} />
      </ToastProvider>,
    )
    fireEvent.click(screen.getByText("Notify"))
  }
  expect(screen.getAllByRole("status").map((item) => item.textContent)).toEqual(
    ["second", "third", "fourth"],
  )
  view.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

test("a standalone component can issue a notification before a provider is attached", () => {
  render(<Trigger />)
  fireEvent.click(screen.getByText("Notify"))
  expect(screen.queryByRole("status")).toBeNull()
})
