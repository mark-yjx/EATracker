// @vitest-environment jsdom
import { useRef } from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { useDialogFocus, useUnsavedChanges } from "./useDialogFocus.ts"

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    {},
  ] as unknown as DOMRectList)
})
afterEach(() => {
  cleanup()
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  document.body.style.overflow = ""
  document
    .querySelectorAll("[data-test-trigger]")
    .forEach((node) => node.remove())
})
function Dialog({
  close,
  empty = false,
  input = false,
  returnFocus,
}: {
  close: () => void
  empty?: boolean
  input?: boolean
  returnFocus?: HTMLElement | null
}) {
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref, close, returnFocus)
  return (
    <div ref={ref} tabIndex={-1} role="dialog">
      {!empty && (
        <>
          <button>First</button>
          {input && <input aria-label="Reason" />}
          <button>Last</button>
        </>
      )}
    </div>
  )
}

test("focus starts at the first input and keyboard wrapping stays within visible controls", () => {
  const close = vi.fn()
  render(<Dialog close={close} input />)
  expect(document.activeElement).toBe(screen.getByLabelText("Reason"))
  act(() => screen.getByRole("button", { name: "Last" }).focus())
  fireEvent.keyDown(document, { key: "Tab" })
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "First" }),
  )
  fireEvent.keyDown(document, { key: "Tab", shiftKey: true })
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Last" }),
  )
  fireEvent.keyDown(document, { key: "ArrowDown" })
  expect(close).not.toHaveBeenCalled()
  fireEvent.keyDown(document, { key: "Escape" })
  expect(close).toHaveBeenCalledOnce()
})

test.each([true, false])(
  "focus escaping the dialog is returned on Tab (reverse=%s)",
  (reverse) => {
    const outside = document.createElement("button")
    outside.dataset.testTrigger = "1"
    document.body.append(outside)
    render(<Dialog close={vi.fn()} />)
    act(() => outside.focus())
    fireEvent.keyDown(document, { key: "Tab", shiftKey: reverse })
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: reverse ? "Last" : "First" }),
    )
  },
)

test("an empty dialog retains focus and uses the latest close callback", () => {
  const first = vi.fn(),
    second = vi.fn()
  const view = render(<Dialog close={first} empty />)
  const dialog = screen.getByRole("dialog")
  expect(document.activeElement).toBe(dialog)
  fireEvent.keyDown(document, { key: "Tab" })
  expect(document.activeElement).toBe(dialog)
  view.rerender(<Dialog close={second} empty />)
  fireEvent.keyDown(document, { key: "Escape" })
  expect(second).toHaveBeenCalledOnce()
  expect(first).not.toHaveBeenCalled()
})

test.each([false, true])(
  "closing restores scroll and a connected trigger, with fallback for removed trigger=%s",
  (removed) => {
    const trigger = document.createElement("button"),
      fallback = document.createElement("button")
    trigger.dataset.testTrigger = "1"
    fallback.dataset.testTrigger = "1"
    fallback.dataset.newCase = "1"
    document.body.append(trigger, fallback)
    trigger.focus()
    document.body.style.overflow = "auto"
    const view = render(<Dialog close={vi.fn()} returnFocus={trigger} />)
    expect(document.body.style.overflow).toBe("hidden")
    if (removed) trigger.remove()
    view.unmount()
    act(() => vi.runOnlyPendingTimers())
    expect(document.activeElement).toBe(removed ? fallback : trigger)
    expect(document.body.style.overflow).toBe("auto")
  },
)

test("unsaved changes warn only while dirty and remove the warning on unmount", () => {
  function Guard({ dirty }: { dirty: boolean }) {
    useUnsavedChanges(dirty)
    return null
  }
  const view = render(<Guard dirty={false} />)
  const unload = () => {
    const event = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(unload()).toBe(false)
  view.rerender(<Guard dirty />)
  expect(unload()).toBe(true)
  view.rerender(<Guard dirty={false} />)
  expect(unload()).toBe(false)
  view.rerender(<Guard dirty />)
  view.unmount()
  expect(unload()).toBe(false)
})
