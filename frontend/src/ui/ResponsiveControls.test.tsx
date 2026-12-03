// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import FilterSelect from "./FilterSelect.tsx"
import ResponsiveDialog from "./ResponsiveDialog.tsx"
import ScrollText from "./ScrollText.tsx"
import SectionTabs from "./SectionTabs.tsx"
import { StageBadge, humanLabel } from "./display.tsx"
const options = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta", description: "Second option" },
  { value: "c", label: "Charlie" },
]
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
function finishClose() {
  act(() => {
    vi.runOnlyPendingTimers()
  })
}

test("compact filter keyboard navigation wraps, supports home/end and commits only the chosen option", () => {
  const changed = vi.fn()
  render(
    <FilterSelect
      label="Stage"
      caption="Current stage"
      value="missing"
      options={options}
      onChange={changed}
      className="synthetic"
    />,
  )
  const trigger = screen.getByRole("button", { name: "Stage: missing" })
  fireEvent.keyDown(trigger, { key: "ArrowUp" })
  const list = screen.getByRole("listbox")
  expect(document.activeElement).toBe(list)
  const active = () =>
    document.getElementById(list.getAttribute("aria-activedescendant")!)
      ?.textContent
  expect(active()).toBe("Charlie")
  fireEvent.keyDown(list, { key: "ArrowDown" })
  expect(active()).toBe("Alpha")
  fireEvent.keyDown(list, { key: "End" })
  expect(active()).toBe("Charlie")
  fireEvent.keyDown(list, { key: "Home" })
  expect(active()).toBe("Alpha")
  fireEvent.keyDown(list, { key: "ArrowUp" })
  expect(active()).toBe("Charlie")
  fireEvent.keyDown(list, { key: " " })
  expect(changed).toHaveBeenCalledExactlyOnceWith("c")
  finishClose()
  expect(screen.queryByRole("listbox")).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test("typeahead accumulates within 700 ms and restarts after a pause without consuming modified shortcuts", () => {
  render(
    <FilterSelect
      label="Stage"
      value="a"
      options={options}
      onChange={vi.fn()}
    />,
  )
  fireEvent.click(screen.getByRole("button"))
  const list = screen.getByRole("listbox")
  const active = () =>
    document.getElementById(list.getAttribute("aria-activedescendant")!)
      ?.textContent
  fireEvent.keyDown(list, { key: "b" })
  expect(active()).toBe("BetaSecond option")
  fireEvent.keyDown(list, { key: "e" })
  expect(active()).toBe("BetaSecond option")
  act(() => vi.advanceTimersByTime(701))
  fireEvent.keyDown(list, { key: "c" })
  expect(active()).toBe("Charlie")
  fireEvent.keyDown(list, { key: "a", ctrlKey: true })
  fireEvent.keyDown(list, { key: "ArrowUp", isComposing: true })
  expect(active()).toBe("Charlie")
  fireEvent.keyDown(list, { key: "Escape" })
  finishClose()
  expect(screen.queryByRole("listbox")).toBeNull()
})

test("searchable filter handles no matches without selecting a hidden option", () => {
  const changed = vi.fn()
  const many = Array.from({ length: 10 }, (_, index) => ({
    value: String(index),
    label: `Option ${index}`,
    description: index === 4 ? "special" : undefined,
  }))
  render(
    <FilterSelect label="Owner" value="0" options={many} onChange={changed} />,
  )
  fireEvent.click(screen.getByRole("button"))
  const search = screen.getByRole("combobox")
  expect(document.activeElement).toBe(search)
  fireEvent.change(search, { target: { value: "missing" } })
  expect(screen.getByRole("status").textContent).toBe("No matching options")
  fireEvent.keyDown(search, { key: "Enter" })
  expect(changed).not.toHaveBeenCalled()
  fireEvent.keyDown(search, { key: "ArrowDown" })
  fireEvent.change(search, { target: { value: "special" } })
  fireEvent.keyDown(search, { key: "Home" })
  fireEvent.keyDown(search, { key: " " })
  expect(changed).not.toHaveBeenCalled()
  fireEvent.keyDown(search, { key: "Enter" })
  expect(changed).toHaveBeenCalledWith("4")
})

test("filter close transitions can be reopened, while disabling an open filter cancels its menu", () => {
  const changed = vi.fn()
  const view = render(
    <FilterSelect
      label="Stage"
      value=""
      options={options}
      onChange={changed}
    />,
  )
  const trigger = screen.getByRole("button")
  expect(screen.getByText("Choose an option")).toBeTruthy()
  fireEvent.click(trigger)
  fireEvent.keyDown(screen.getByRole("listbox"), { key: "Tab" })
  fireEvent.click(trigger)
  finishClose()
  expect(screen.getByRole("listbox")).toBeTruthy()
  fireEvent.click(trigger)
  finishClose()
  expect(screen.queryByRole("listbox")).toBeNull()
  fireEvent.keyDown(trigger, { key: "ArrowDown" })
  view.rerender(
    <FilterSelect
      label="Stage"
      value=""
      options={options}
      onChange={changed}
      disabled
    />,
  )
  expect(screen.queryByRole("listbox")).toBeNull()
  fireEvent.keyDown(trigger, { key: "ArrowDown" })
  expect(screen.queryByRole("listbox")).toBeNull()
})

test("filter closes on outside pointer or focus and retains selected-option description", () => {
  const changed = vi.fn()
  render(
    <>
      <FilterSelect
        label="Stage"
        value="b"
        options={options}
        onChange={changed}
      />
      <button>Elsewhere</button>
    </>,
  )
  const trigger = screen.getByRole("button", { name: "Stage: Beta" })
  fireEvent.click(trigger)
  const option = screen.getByRole("option", { name: "Beta" })
  expect(option.getAttribute("aria-selected")).toBe("true")
  expect(option.getAttribute("aria-describedby")).toBeTruthy()
  fireEvent.mouseDown(option)
  fireEvent.pointerDown(option)
  expect(screen.getByRole("listbox")).toBeTruthy()
  fireEvent.pointerDown(document.body)
  finishClose()
  expect(screen.queryByRole("listbox")).toBeNull()
  fireEvent.click(trigger)
  fireEvent.focusIn(screen.getByRole("button", { name: "Elsewhere" }))
  finishClose()
  expect(screen.queryByRole("listbox")).toBeNull()
})

test("filter geometry uses the visual viewport, opens above a low trigger and cleans viewport listeners", () => {
  const viewport = {
    offsetTop: 10,
    offsetLeft: 5,
    width: 320,
    height: 600,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: viewport,
  })
  const view = render(
    <FilterSelect
      label="Stage"
      value="a"
      options={options}
      onChange={vi.fn()}
    />,
  )
  const trigger = screen.getByRole("button")
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
    top: 520,
    bottom: 550,
    left: 290,
    width: 60,
    right: 350,
    height: 30,
    x: 290,
    y: 520,
    toJSON: () => ({}),
  })
  fireEvent.click(trigger)
  const panel = document.querySelector<HTMLElement>(".filter-select-menu")!
  expect(panel.classList.contains("is-above")).toBe(true)
  expect(panel.style.width).toBe("256px")
  expect(panel.style.left).toBe("57px")
  expect(panel.style.top).toBe("513px")
  fireEvent.resize(window)
  fireEvent.scroll(window)
  expect(viewport.addEventListener).toHaveBeenCalledTimes(2)
  view.unmount()
  expect(viewport.removeEventListener).toHaveBeenCalledTimes(2)
  Object.defineProperty(window, "visualViewport", {
    configurable: true,
    value: undefined,
  })
})

test("responsive dialog traps tab focus, restores body scrolling and returns focus to its trigger", () => {
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    { width: 1 },
  ] as unknown as DOMRectList)
  const trigger = document.createElement("button")
  document.body.append(trigger)
  trigger.focus()
  document.body.style.overflow = "scroll"
  const close = vi.fn()
  const view = render(
    <ResponsiveDialog
      open
      title="Review"
      onClose={close}
      wide
      footer={<button>Confirm</button>}
    >
      <input aria-label="Reason" />
    </ResponsiveDialog>,
  )
  const dialog = screen.getByRole("dialog")
  const first = screen.getByRole("button", { name: "Close Review" }),
    last = screen.getByRole("button", { name: "Confirm" })
  expect(document.body.style.overflow).toBe("hidden")
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true })
  expect(document.activeElement).toBe(last)
  fireEvent.keyDown(dialog, { key: "Tab" })
  expect(document.activeElement).toBe(first)
  fireEvent.keyDown(dialog, { key: "Escape" })
  fireEvent.keyDown(dialog, { key: "a" })
  expect(close).not.toHaveBeenCalled()
  fireEvent(dialog, new Event("cancel", { cancelable: true }))
  expect(close).toHaveBeenCalledOnce()
  view.unmount()
  expect(document.body.style.overflow).toBe("scroll")
  expect(document.activeElement).toBe(trigger)
  trigger.remove()
  document.body.style.overflow = ""
})

test("dialog backdrop only dismisses outside its bounds and never for a content click", () => {
  const close = vi.fn()
  render(
    <ResponsiveDialog open title="Review" onClose={close}>
      <button>Inside</button>
    </ResponsiveDialog>,
  )
  const dialog = screen.getByRole("dialog")
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
    left: 10,
    right: 100,
    top: 10,
    bottom: 100,
  } as DOMRect)
  fireEvent.click(dialog, { clientX: 50, clientY: 50 })
  fireEvent.click(screen.getByRole("button", { name: "Inside" }))
  expect(close).not.toHaveBeenCalled()
  fireEvent.click(dialog, { clientX: 0, clientY: 50 })
  expect(close).toHaveBeenCalledOnce()
})

test("responsive tabs update orientation with media changes and use the appropriate arrow keys", () => {
  let matches = false
  let listener: () => void
  const remove = vi.fn()
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return matches
    },
    addEventListener: (_: string, fn: () => void) => {
      listener = fn
    },
    removeEventListener: remove,
  }))
  const changed = vi.fn()
  const items = options.map((item) => ({
    value: item.value,
    label: item.label,
  }))
  const view = render(
    <SectionTabs
      id="synthetic"
      label="Case parts"
      items={items}
      value="a"
      onChange={changed}
      orientation="responsive"
      sharedPanelId="shared"
    />,
  )
  const tabs = screen.getAllByRole("tab")
  expect(screen.getByRole("tablist").getAttribute("aria-orientation")).toBe(
    "vertical",
  )
  fireEvent.keyDown(tabs[0], { key: "ArrowUp" })
  expect(changed).toHaveBeenLastCalledWith("c")
  expect(document.activeElement).toBe(tabs[2])
  fireEvent.keyDown(tabs[2], { key: "ArrowDown" })
  expect(changed).toHaveBeenLastCalledWith("a")
  matches = true
  act(() => listener())
  expect(screen.getByRole("tablist").getAttribute("aria-orientation")).toBe(
    "horizontal",
  )
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" })
  expect(changed).toHaveBeenLastCalledWith("b")
  fireEvent.keyDown(tabs[0], { key: "ArrowLeft" })
  expect(changed).toHaveBeenLastCalledWith("c")
  fireEvent.keyDown(tabs[1], { key: "Home" })
  expect(changed).toHaveBeenLastCalledWith("a")
  fireEvent.keyDown(tabs[0], { key: "End" })
  expect(changed).toHaveBeenLastCalledWith("c")
  const count = changed.mock.calls.length
  fireEvent.keyDown(tabs[0], { key: "End", ctrlKey: true })
  fireEvent.keyDown(tabs[0], { key: "x" })
  expect(changed).toHaveBeenCalledTimes(count)
  fireEvent.click(tabs[1])
  expect(changed).toHaveBeenLastCalledWith("b")
  expect(tabs[0].getAttribute("aria-controls")).toBe("shared")
  view.unmount()
  expect(remove).toHaveBeenCalledOnce()
})

test("scrolling labels measure overflow and recalculate when their content or width changes", () => {
  let callback: () => void
  const disconnect = vi.fn()
  let width = 100
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => width,
  )
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(200)
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        callback = cb
      }
      observe() {}
      disconnect = disconnect
    },
  )
  const view = render(
    <ScrollText title="Full synthetic text" className="extra">
      Synthetic text
    </ScrollText>,
  )
  const label = screen.getByTitle("Full synthetic text")
  expect(label.classList.contains("is-overflowing")).toBe(true)
  expect(label.style.getPropertyValue("--scroll-shift")).toBe("-104px")
  width = 250
  act(() => callback())
  expect(label.classList.contains("is-overflowing")).toBe(false)
  expect(label.getAttribute("title")).toBeNull()
  view.rerender(<ScrollText title="Replacement">Replacement</ScrollText>)
  expect(disconnect).toHaveBeenCalledOnce()
  view.unmount()
  expect(disconnect).toHaveBeenCalledTimes(2)
})

test("scrolling text degrades gracefully without ResizeObserver and stage tones remain explicit", () => {
  vi.stubGlobal("ResizeObserver", undefined)
  render(
    <>
      <ScrollText title="Short">Short</ScrollText>
      {["Requested", "Approved", "Paid", "Reconciled"].map((stage) => (
        <StageBadge key={stage} stage={stage} />
      ))}
    </>,
  )
  expect(
    screen.getByText("Short").parentElement?.getAttribute("title"),
  ).toBeNull()
  expect(screen.getByText("Requested").className).toContain("neutral")
  expect(screen.getByText("Approved").className).toContain("info")
  expect(screen.getByText("Paid").className).toContain("success")
  expect(humanLabel("  ")).toBe("")
  expect(humanLabel("source.some_field")).toBe("Source some field")
})

test("filter scrolling moves only the menu viewport to the active option", () => {
  render(
    <FilterSelect
      label="Stage"
      value="a"
      options={options}
      onChange={vi.fn()}
    />,
  )
  fireEvent.click(screen.getByRole("button"))
  const list = screen.getByRole("listbox")
  const rect = (top: number, bottom: number) => ({
    top,
    bottom,
    left: 0,
    right: 100,
    width: 100,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  })
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(rect(100, 200))
  for (const option of screen.getAllByRole("option"))
    vi.spyOn(option, "getBoundingClientRect").mockReturnValue(rect(210, 240))
  fireEvent.keyDown(list, { key: "End" })
  expect(list.scrollTop).toBe(40)
  for (const option of screen.getAllByRole("option"))
    vi.mocked(option.getBoundingClientRect).mockReturnValue(rect(70, 90))
  fireEvent.keyDown(list, { key: "Home" })
  expect(list.scrollTop).toBe(10)
})

test("mouse preview updates the highlighted option while touch movement leaves it alone", () => {
  render(
    <FilterSelect
      label="Stage"
      value="a"
      options={options}
      onChange={vi.fn()}
    />,
  )
  fireEvent.click(screen.getByRole("button"))
  const option = screen.getByRole("option", { name: "Charlie" })
  const pointer = (pointerType: string) => {
    const event = new Event("pointermove", { bubbles: true })
    Object.defineProperty(event, "pointerType", { value: pointerType })
    fireEvent(option, event)
  }
  pointer("touch")
  expect(option.className).not.toContain("is-active")
  pointer("mouse")
  expect(option.className).toContain("is-active")
})
