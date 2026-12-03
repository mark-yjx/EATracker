// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useRef } from "react"
import { afterEach, expect, test, vi } from "vitest"
import {
  CopyValue,
  useCaseLayout,
  layoutFor,
  appLayoutFor,
} from "./CaseLayout.tsx"

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

test.each([
  [639, "narrow", "narrow"],
  [640, "medium", "narrow"],
  [699, "medium", "narrow"],
  [700, "medium", "medium"],
  [1099, "medium", "medium"],
  [1100, "medium", "wide"],
  [1199, "medium", "wide"],
  [1200, "wide", "wide"],
] as const)(
  "%i width observes both standalone and application breakpoints",
  (width, standalone, app) => {
    expect(layoutFor(width)).toBe(standalone)
    expect(appLayoutFor(width)).toBe(app)
  },
)

function Harness({
  app = false,
  attach = true,
}: {
  app?: boolean
  attach?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const layout = useCaseLayout(ref)
  return (
    <div className={app ? "rd-app" : ""}>
      {attach && <div ref={ref} />}
      <output>{layout}</output>
    </div>
  )
}

test.each([false, true])(
  "container resize changes the current layout (app=%s)",
  (app) => {
    let resize: ResizeObserverCallback
    const disconnect = vi.fn(),
      observe = vi.fn()
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          resize = callback
        }
        observe = observe
        disconnect = disconnect
      },
    )
    const view = render(<Harness app={app} />)
    expect(observe).toHaveBeenCalledOnce()
    act(() =>
      resize(
        [{ contentRect: { width: 650 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      ),
    )
    expect(screen.getByRole("status").textContent).toBe(
      app ? "narrow" : "medium",
    )
    act(() =>
      resize(
        [{ contentRect: { width: 1250 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      ),
    )
    expect(screen.getByRole("status").textContent).toBe("wide")
    view.unmount()
    expect(disconnect).toHaveBeenCalledOnce()
  },
)

test("an absent layout target or unavailable observer remains usable", () => {
  vi.stubGlobal("ResizeObserver", undefined)
  const view = render(<Harness attach={false} />)
  expect(screen.getByRole("status").textContent).toBe(
    layoutFor(window.innerWidth),
  )
  view.unmount()
  render(<Harness />)
  expect(screen.getByRole("status").textContent).toBe(
    layoutFor(window.innerWidth),
  )
})

test.each(["success", "denied", "unavailable"])(
  "copy reference reports %s and resets its transient message",
  async (outcome) => {
    vi.useFakeTimers()
    const writeText =
      outcome === "denied"
        ? vi.fn().mockRejectedValue(new Error("Denied"))
        : vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: outcome === "unavailable" ? undefined : { writeText },
    })
    render(
      <CopyValue
        value="AEA-123"
        label="Payment ID"
        text={outcome === "success" ? "AEA-123" : undefined}
      />,
    )
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Copy Payment ID" })),
    )
    expect(screen.getByRole("status").textContent).toBe(
      outcome === "success" ? "Copied" : "Select and copy",
    )
    if (outcome !== "unavailable")
      expect(writeText).toHaveBeenCalledExactlyOnceWith("AEA-123")
    act(() => vi.advanceTimersByTime(1800))
    expect(screen.getByRole("status").textContent).toBe("")
  },
)
