// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest"
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import type { TeamInsights } from "../api/insights.ts"
import { filterButton, selectFilter } from "../test/filterSelect.ts"
import ActivityPanel from "./ActivityPanel.tsx"
import {
  calendarDays,
  calendarLabel,
  calendarMonthLabels,
  calendarWeeks,
  countScale,
  dateTickIndices,
  intensityLegend,
  intensityLevel,
} from "./activityChart.ts"

afterEach(cleanup)
function report(days = 7, start = "2026-10-16"): TeamInsights["activity"] {
  const daily = Array.from({ length: days }, (_, index) => ({
    date: new Date(
      new Date(`${start}T00:00:00Z`).getTime() + index * 86_400_000,
    )
      .toISOString()
      .slice(0, 10),
    created: index % 3,
    completed: index === 1 ? 4 : index === days - 1 ? 2 : 0,
    transferred: index === 0 ? 1 : 0,
  }))
  return {
    days,
    start,
    end: daily[daily.length - 1].date,
    daily,
    totals: {
      created: daily.reduce((sum, day) => sum + day.created, 0),
      completed: daily.reduce((sum, day) => sum + day.completed, 0),
      transferred: 1,
    },
    contributors: [],
  }
}
test("integer count ticks and quantitative heatmap bins preserve small nonzero counts", () => {
  expect(countScale(0)).toEqual({ ceiling: 1, ticks: [0, 1] })
  expect(countScale(1).ticks).toEqual([0, 1])
  expect(countScale(4).ticks).toEqual([0, 1, 2, 3, 4])
  for (const peak of [5, 11, 19, 101]) {
    const scale = countScale(peak)
    expect(scale.ceiling).toBeGreaterThanOrEqual(peak)
    expect(scale.ticks.every(Number.isInteger)).toBe(true)
    expect(scale.ticks.length).toBeLessThanOrEqual(6)
  }
  expect(intensityLevel(0, 100)).toBe(0)
  expect(intensityLevel(1, 100)).toBe(1)
  expect(intensityLevel(100, 100)).toBe(4)
  expect(intensityLegend(100).map((bin) => bin.label)).toEqual([
    "0",
    "1–25",
    "26–50",
    "51–75",
    "76–100",
  ])
  for (const peak of [1, 4, 5, 100])
    for (let count = 0; count <= peak; count++) {
      const bin = intensityLegend(peak).find(
        (item) => item.level === intensityLevel(count, peak),
      )
      expect(count).toBeGreaterThanOrEqual(bin!.min)
      expect(count).toBeLessThanOrEqual(bin!.max)
    }
})
test("calendar alignment preserves business dates through daylight saving and month boundaries", () => {
  const data = report(30, "2026-09-23"),
    days = calendarDays(data),
    weeks = calendarWeeks(days)
  expect(days).toHaveLength(30)
  expect(days[11].date).toBe("2026-10-04")
  expect(calendarLabel("2026-10-04", { weekday: "long" })).toBe("Sunday")
  expect(weeks[0].slice(0, 2)).toEqual([null, null])
  expect(weeks[0][2]?.date).toBe("2026-09-23")
  expect(weeks.flat().filter(Boolean)).toHaveLength(30)
  const september = calendarLabel("2026-09-23", { month: "short" })
  expect(calendarMonthLabels(weeks)).toEqual([
    { label: `${september} / Oct`, index: 0 },
  ])
  expect(
    calendarMonthLabels(
      calendarWeeks(calendarDays(report(30, "2026-09-30"))),
    )[0].label,
  ).toBe(`${september} / Oct`)
  expect(dateTickIndices(7)).toEqual([0, 1, 2, 3, 4, 5, 6])
  expect(dateTickIndices(30)).toEqual([0, 7, 14, 21, 29])
  expect(dateTickIndices(90)).toEqual([0, 14, 28, 42, 56, 70, 89])
})
test("trend, calendar and day selector share exact counts and retain the date on metric changes", async () => {
  const { container } = render(
    <ActivityPanel data={report()} detailed personal />,
  )
  const trend = screen.getByRole("group", {
    name: "Tasks completed daily trend",
  })
  const calendar = screen.getByRole("group", {
    name: "Tasks completed activity calendar",
  })
  expect(within(trend).getAllByRole("button")).toHaveLength(7)
  expect(within(calendar).getAllByRole("button")).toHaveLength(7)
  await userEvent.click(
    within(trend).getByRole("button", {
      name: "17 Oct 2026: 4 tasks completed",
    }),
  )
  expect(
    within(calendar)
      .getByRole("button", { name: "17 Oct 2026: 4 tasks completed" })
      .getAttribute("aria-pressed"),
  ).toBe("true")
  expect(
    container.querySelector(".activity-day-detail")?.getAttribute("data-date"),
  ).toBe("2026-10-17")
  expect(screen.getByRole("status").textContent).toBe(
    "17 Oct 2026 · 4 tasks completed",
  )
  await userEvent.click(screen.getByRole("button", { name: /Cases created/ }))
  expect(screen.getByRole("status").textContent).toBe(
    "17 Oct 2026 · 1 cases created",
  )
  expect(filterButton("Inspect a day").getAttribute("aria-label")).toBe(
    "Inspect a day: 17 Oct 2026",
  )
  await selectFilter("Inspect a day", "16 Oct 2026")
  expect(
    container.querySelectorAll(
      'button[data-date="2026-10-16"][aria-pressed="true"]',
    ),
  ).toHaveLength(2)
  expect(
    container.querySelector(
      '.activity-selected-counts [data-metric="transferred"] dd',
    )?.textContent,
  ).toBe("1")
  expect(
    screen.getByRole("heading", { name: "Your recorded activity" }),
  ).toBeTruthy()
})
test("keyboard navigation roves through real days in both views, including first and last", async () => {
  const { container } = render(
    <ActivityPanel
      data={report(30, "2026-09-23")}
      detailed={false}
      personal={false}
    />,
  )
  const trend = container.querySelector<HTMLButtonElement>(
    '.activity-trend-day[tabindex="0"]',
  )!
  trend.focus()
  await userEvent.keyboard("{Home}{ArrowRight}")
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-09-24")
  expect(screen.getByRole("status").textContent).toBe(
    "24 Sept 2026 · 4 tasks completed",
  )
  await userEvent.keyboard("{End}")
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-10-22")
  await userEvent.click(
    screen.getByRole("button", { name: /Calendar & daily details/ }),
  )
  const calendar = container.querySelector<HTMLButtonElement>(
    '.activity-heatmap-day[tabindex="0"]',
  )!
  calendar.focus()
  await userEvent.keyboard("{Home}{ArrowRight}{ArrowDown}")
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-10-01")
  expect(
    container.querySelectorAll('.activity-trend-day[tabindex="0"]'),
  ).toHaveLength(1)
  expect(
    container.querySelectorAll('.activity-heatmap-day[tabindex="0"]'),
  ).toHaveLength(1)
  await userEvent.keyboard("{End}{ArrowDown}")
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-10-22")
})
test("valid zero activity, unavailable data and missing daily records are distinct", async () => {
  const data = report()
  data.daily = data.daily.map((day) => ({
    ...day,
    created: 0,
    completed: 0,
    transferred: 0,
  }))
  data.totals = { created: 0, completed: 0, transferred: 0 }
  const { container, rerender } = render(
    <ActivityPanel data={data} detailed={false} personal={false} />,
  )
  expect(screen.getByText("No activity in this period")).toBeTruthy()
  expect(
    container.querySelectorAll(".activity-heatmap-day.intensity-0"),
  ).toHaveLength(7)
  expect(
    container.querySelectorAll(".activity-trend-day.is-zero"),
  ).toHaveLength(7)
  rerender(
    <ActivityPanel
      data={{ ...data, daily: data.daily.slice(1) }}
      detailed={false}
      personal={false}
    />,
  )
  expect(screen.queryByText("No activity in this period")).toBeNull()
  expect(
    screen.getByText("6 of 7 days reported · missing days are unfilled"),
  ).toBeTruthy()
  expect(container.querySelectorAll(".activity-heatmap-day")).toHaveLength(6)
  await userEvent.click(
    screen.getByRole("button", { name: /Calendar & daily details/ }),
  )
  expect(screen.getAllByRole("img", { name: "16 Oct 2026: no data" })).toHaveLength(2)
  rerender(
    <ActivityPanel
      data={{ ...data, daily: [] }}
      detailed={false}
      personal={false}
    />,
  )
  expect(
    screen.getByRole("heading", { name: "Activity data unavailable" }),
  ).toBeTruthy()
  expect(container.querySelectorAll(".activity-heatmap-day")).toHaveLength(0)
})
test("90 days remain individually selectable with bounded date ticks and explicit density", () => {
  const data = report(90, "2026-07-25")
  const { container } = render(
    <ActivityPanel data={data} detailed={false} personal={false} />,
  )
  expect(container.querySelectorAll(".activity-trend-day")).toHaveLength(90)
  expect(container.querySelectorAll(".activity-heatmap-day")).toHaveLength(90)
  expect(container.querySelectorAll(".activity-x-tick")).toHaveLength(7)
  expect(
    container
      .querySelector(".activity-trend-scroll")
      ?.getAttribute("data-dense"),
  ).toBe("true")
  expect(
    container.querySelectorAll(".activity-trend-day .activity-bar-value"),
  ).toHaveLength(1)
  expect(container.querySelectorAll(".activity-calendar-padding")).toHaveLength(
    8,
  )
  expect(screen.getByLabelText("Activity count legend").textContent).toBe(
    "01234",
  )
})
test("refresh preserves the selected date, then picks a real day when it leaves the window", async () => {
  const data = report(),
    { container, rerender } = render(
      <ActivityPanel data={data} detailed={false} personal={false} />,
    )
  await userEvent.click(
    screen.getByRole("button", { name: /Calendar & daily details/ }),
  )
  await selectFilter("Inspect a day", "16 Oct 2026")
  rerender(
    <ActivityPanel
      data={{
        ...data,
        daily: data.daily.map((day) =>
          day.date === "2026-10-16" ? { ...day, completed: 3 } : day,
        ),
      }}
      detailed={false}
      personal={false}
    />,
  )
  expect(screen.getByRole("status").textContent).toBe(
    "16 Oct 2026 · 3 tasks completed",
  )
  rerender(
    <ActivityPanel
      data={report(7, "2026-10-17")}
      detailed={false}
      personal={false}
    />,
  )
  expect(
    container.querySelector(".activity-day-detail")?.getAttribute("data-date"),
  ).toBe("2026-10-23")
  expect(screen.getByRole("status").textContent).toBe(
    "23 Oct 2026 · 2 tasks completed",
  )
})
test("pointer preview and activity help reveal exact data without mixing task and case completion", async () => {
  const { container } = render(
    <ActivityPanel data={report()} detailed={false} personal />,
  )
  const bar = container.querySelector<HTMLButtonElement>(
    '.activity-trend-day[data-date="2026-10-17"]',
  )!
  // PointerEvent is not implemented by every jsdom version; define only this event's pointer type.
  const pointer = new MouseEvent("pointerover", { bubbles: true })
  Object.defineProperty(pointer, "pointerType", { value: "mouse" })
  fireEvent(bar, pointer)
  expect(screen.getByRole("status").textContent).toBe(
    "17 Oct 2026 · 4 tasks completed",
  )
  await userEvent.click(
    screen.getByRole("button", { name: "How activity is recorded" }),
  )
  const help = screen.getByRole("dialog", { name: "How activity is recorded" })
  expect(help.textContent).toContain("not a closed case or a payment")
  expect(help.textContent).toContain("Only events recorded by you")
  expect(help.textContent).toContain("Sydney business calendar")
  await userEvent.keyboard("{Escape}")
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("clicking an already-hovered day reveals the linked offscreen calendar without moving it on hover", () => {
  const { container } = render(
    <ActivityPanel
      data={report(90, "2026-07-25")}
      detailed={false}
      personal={false}
    />,
  )
  const date = "2026-10-17"
  const bar = container.querySelector<HTMLButtonElement>(
    `.activity-trend-day[data-date="${date}"]`,
  )!
  const cell = container.querySelector<HTMLButtonElement>(
    `.activity-heatmap-day[data-date="${date}"]`,
  )!
  const scroll = container.querySelector<HTMLDivElement>(
    ".activity-heatmap-scroll",
  )!
  scroll.scrollLeft = 0
  scroll.getBoundingClientRect = () => ({ left: 0, right: 200 }) as DOMRect
  cell.getBoundingClientRect = () => ({ left: 400, right: 420 }) as DOMRect
  const hover = new MouseEvent("pointerover", { bubbles: true })
  Object.defineProperty(hover, "pointerType", { value: "mouse" })
  fireEvent(bar, hover)
  expect(
    container.querySelector(".activity-day-detail")?.getAttribute("data-date"),
  ).toBe(date)
  expect(scroll.scrollLeft).toBe(0)
  fireEvent.click(bar)
  expect(
    container.querySelector(".activity-day-detail")?.getAttribute("data-date"),
  ).toBe(date)
  expect(scroll.scrollLeft).toBeGreaterThan(0)
})

test("colleague activity retains exact attribution and counts", () => {
  const data = report()
  data.contributors = [
    {
      user_id: "user-1",
      display_name: "Sam Lee",
      created: 3,
      completed: 5,
      transferred: 2,
    },
  ]
  render(<ActivityPanel data={data} detailed personal={false} />)
  const table = screen.getByRole("heading", { name: "Activity by colleague" })
    .parentElement!
  expect(within(table).getByRole("row", { name: "Sam Lee 3 5 2" })).toBeTruthy()
})

test("calendar keys skip missing dates and stop at missing boundaries without changing selection", () => {
  const data = report(14, "2026-10-01")
  data.daily = data.daily.filter(
    (day) => !["2026-10-02", "2026-10-14"].includes(day.date),
  )
  const { container } = render(
    <ActivityPanel data={data} detailed personal={false} />,
  )
  const first = container.querySelector<HTMLButtonElement>(
    '.activity-heatmap-day[data-date="2026-10-01"]',
  )!
  first.focus()
  fireEvent.keyDown(first, { key: "ArrowDown" })
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-10-03")
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" })
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-10-01")
  fireEvent.keyDown(document.activeElement!, { key: "End" })
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-10-13")
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" })
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-10-13")
  fireEvent.keyDown(document.activeElement!, { key: "Escape" })
  expect(document.activeElement?.getAttribute("data-date")).toBe("2026-10-13")
})
