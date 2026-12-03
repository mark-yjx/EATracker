// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest"
// jsdom omits AnimationEvent; install browser feature detection before React loads.
vi.hoisted(() => {
  vi.stubGlobal("AnimationEvent", Event)
})
afterAll(() => vi.unstubAllGlobals())
import BlockerReviewHistory from "./BlockerReviewHistory.tsx"
import { BlockerStatus, StageProgress } from "./StageProgress.tsx"
import JourneyStageRecord from "./JourneyStageRecord.tsx"
import JourneyProgress from "./JourneyProgress.tsx"
import NextStep from "./NextStep.tsx"
import InsightBreakdownList from "./InsightBreakdownList.tsx"
import WorkspaceTabs from "./WorkspaceTabs.tsx"
import { lifecycleStages, type Next } from "./lifecycle.ts"
import { getCaseBlockers, type Blocker } from "../api/caseDetails.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import { caseRecord, deferred } from "../test/fixtures.ts"
import { calculationFixture } from "../test/calculationFixture.ts"

vi.mock("../api/caseDetails.ts", async (original) => ({
  ...(await original<typeof import("../api/caseDetails.ts")>()),
  getCaseBlockers: vi.fn(),
}))
vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
vi.mock("./CaseHistory.tsx", () => ({
  default: ({ stage }: { stage: string }) => <p>Saved history: {stage}</p>,
}))
const blocker = (patch: Partial<Blocker> = {}): Blocker => ({
  id: 1,
  case_id: 12,
  description: "**Missing letter**",
  created_by_user_id: "ops",
  created_at: "2026-11-13T01:00:00Z",
  updated_at: "2026-11-14T01:00:00Z",
  resolved_at: null,
  resolved_by_user_id: null,
  resolution_note: null,
  is_resolved: false,
  case_version: 1,
  ...patch,
})
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getCaseBlockers).mockResolvedValue([])
  vi.mocked(useOptionalAuth).mockReturnValue(null)
})
afterEach(cleanup)

test("blocker review history distinguishes earlier approvals from the current independent decision", async () => {
  const statuses = [
    "pending_review",
    "approved",
    "changes_requested",
    "withdrawn",
    "resolved",
  ]
  vi.mocked(getCaseBlockers).mockResolvedValue([
    blocker({
      resolution_entries: statuses.map((status, index) => ({
        id: String(index),
        status,
        note: `Recorded ${status}`,
        note_format: "markdown",
        evidence_reference: index
          ? "Email 12"
          : "https://example.test/evidence",
        blocker_description: "Missing letter",
        actor_user_id: "ops",
        actor_name: index ? "Supervisor" : undefined,
        review_of_id: index ? "0" : null,
        created_at: "2026-11-14T01:00:00Z",
      })),
    }),
    blocker({ id: 2, description: "Still open" }),
  ])
  render(<BlockerReviewHistory caseId={12} version={1} />)
  await screen.findByRole("heading", { name: "Missing letter" })
  expect(screen.getByText("Team member")).toBeTruthy()
  expect(screen.getAllByText("Historical")).toHaveLength(1)
  expect(screen.getByText("Recorded by", { exact: false })).toBeTruthy()
  expect(screen.queryByRole("heading", { name: "Still open" })).toBeNull()
  expect(
    screen.getAllByText(
      "Reviewed the submitted explanation and attached evidence.",
    ),
  ).toHaveLength(4)
})
test("legacy resolutions keep their original note and optional timestamp with a clear history label", async () => {
  vi.mocked(getCaseBlockers).mockResolvedValue([
    blocker({
      is_resolved: true,
      resolved_at: "2026-11-14T01:00:00Z",
      resolution_note: "Original approval",
    }),
    blocker({ id: 2, description: "Older legacy", is_resolved: true }),
  ])
  render(<BlockerReviewHistory caseId={12} version={1} />)
  await screen.findByText("Original approval")
  expect(screen.getAllByText("Earlier resolution")).toHaveLength(2)
  expect(
    screen.getAllByText(
      "This record predates the independent review workflow.",
    ),
  ).toHaveLength(2)
})
test.each([new Error("History outage"), "offline"])(
  "blocker history loading failures can be retried",
  async (cause) => {
    vi.mocked(getCaseBlockers)
      .mockRejectedValueOnce(cause)
      .mockResolvedValue([])
    render(<BlockerReviewHistory caseId={12} version={1} />)
    const retry = await screen.findByRole("button", {
      name: "Retry resolution history",
    })
    expect(screen.getByRole("alert").textContent).toContain(
      cause instanceof Error
        ? cause.message
        : "Resolution history is unavailable.",
    )
    fireEvent.click(retry)
    await act(async () => {})
    expect(screen.queryByRole("region")).toBeNull()
  },
)
test.each([true, false])(
  "unmounted blocker history ignores a late response (reject %s)",
  async (rejects) => {
    const pending = deferred<Blocker[]>()
    vi.mocked(getCaseBlockers).mockReturnValue(pending.promise)
    const view = render(<BlockerReviewHistory caseId={12} version={1} />)
    const signal = vi.mocked(getCaseBlockers).mock.calls[0][1]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () =>
      rejects
        ? pending.reject("late")
        : pending.resolve([blocker({ is_resolved: true })]),
    )
    expect(screen.queryByRole("region")).toBeNull()
  },
)
test.each(["compact", "full"] as const)(
  "stage %s rendering handles forward/back transitions and clears arrival animation",
  (variant) => {
    const view = render(
      <StageProgress
        stage="Requested"
        variant={variant}
        allowedNext={["Approved"]}
        owner="Operator"
      />,
    )
    expect(screen.getByText("Next stage: Approved")).toBeTruthy()
    view.rerender(
      <StageProgress
        stage="Paid"
        variant={variant}
        allowedNext={["Reconciled"]}
        nextAction="Verify final execution"
      />,
    )
    expect(screen.getByText("Next: Verify final execution")).toBeTruthy()
    expect(view.container.querySelector(".is-arriving")).toBeTruthy()
    fireEvent.animationEnd(
      view.container.querySelector(
        variant === "compact" ? ".is-arriving" : ".is-arriving .sp-node",
      )!,
    )
    expect(view.container.querySelector(".is-arriving")).toBeNull()
    view.rerender(<StageProgress stage="Approved" variant={variant} />)
    expect(view.container.querySelector(".is-back")).toBeTruthy()
  },
)
test.each([
  "Requested",
  "Approved",
  "Submitted to HR",
  "Payroll Processing",
  "Paid",
  "Reconciled",
  "unrecognised",
])(
  "full stage track exposes the saved %s state and accessible progress",
  (stage) => {
    render(<StageProgress stage={stage} variant="full" owner="Operator" />)
    expect(screen.getAllByRole("listitem")).toHaveLength(6)
    if (stage === "Reconciled")
      expect(screen.getByText("Complete")).toBeTruthy()
    else if (stage === "unrecognised")
      expect(screen.getByText("Stage not recognised")).toBeTruthy()
    else
      expect(
        screen.getByText(
          `Stage ${lifecycleStages.indexOf(stage as typeof lifecycleStages[number]) + 1} of 6`,
        ),
      ).toBeTruthy()
  },
)
test("compact unknown stage remains labelled and optional label/next controls hide only presentation", () => {
  const view = render(<StageProgress stage="unrecognised" variant="compact" />)
  expect(screen.getByText("Unknown stage: unrecognised")).toBeTruthy()
  view.rerender(
    <StageProgress stage="Reconciled" variant="compact" showNext={false} />,
  )
  expect(view.container.querySelector(".sp-next-inline")).toBeNull()
  view.rerender(
    <StageProgress stage="Paid" variant="compact" showLabel={false} />,
  )
  expect(view.container.querySelector(".sp-text")).toBeNull()
  view.rerender(<StageProgress stage="Paid" variant="full" showNext={false} />)
  expect(view.container.querySelector(".sp-next")).toBeNull()
})
test.each(["full", "compact"] as const)(
  "blocker %s status flashes only after changes and retains reasons",
  (variant) => {
    const view = render(
      <BlockerStatus isBlocked={false} blockers={[]} variant={variant} />,
    )
    expect(view.container.querySelector(".is-cleared")).toBeNull()
    view.rerender(
      <BlockerStatus
        isBlocked
        blockers={[{ description: "Waiting for letter" }]}
        variant={variant}
      />,
    )
    expect(view.container.querySelector(".is-added")).toBeTruthy()
    fireEvent.animationEnd(view.container.firstElementChild!)
    expect(view.container.querySelector(".is-added")).toBeNull()
    view.rerender(
      <BlockerStatus
        isBlocked
        blockers={[
          { description: "Waiting for letter" },
          { description: "Second issue" },
        ]}
        variant={variant}
      />,
    )
    expect(screen.getByText("Waiting for letter")).toBeTruthy()
    view.rerender(
      <BlockerStatus isBlocked={false} blockers={[]} variant={variant} />,
    )
    expect(view.container.querySelector(".is-cleared")).toBeTruthy()
    fireEvent.animationEnd(view.container.firstElementChild!)
    expect(view.container.querySelector(".is-cleared")).toBeNull()
    view.rerender(<BlockerStatus isBlocked blockers={[]} variant={variant} />)
    expect(
      screen.getByText(
        variant === "full" ? "Reason not recorded" : "1 blocker",
      ),
    ).toBeTruthy()
  },
)
test("saved journey records open the intended section and show missing request fields without inventing values", () => {
  const onOpen = vi.fn()
  const record = {
    ...caseRecord(),
    stage: "Reconciled",
    approved_hours: null,
    agreed_rate: null,
    work_start_date: null,
    work_end_date: null,
  }
  const props = {
    record,
    calculation: undefined,
    aboveEa: null,
    payrollCycle: "November",
    message: String,
    onOpen,
  }
  const view = render(<JourneyStageRecord {...props} stage="Requested" />)
  expect(screen.getByText("Checking…")).toBeTruthy()
  expect(screen.getAllByText("Not supplied").length).toBeGreaterThan(3)
  fireEvent.click(screen.getByRole("button", { name: "Open request details" }))
  fireEvent.click(screen.getByRole("button", { name: "Review calculation" }))
  fireEvent.click(
    screen.getByRole("button", { name: "View full Case history" }),
  )
  expect(onOpen.mock.calls.map((call) => call[0])).toEqual([
    "details",
    "calculation",
    "history",
  ])
  view.rerender(
    <JourneyStageRecord
      {...props}
      calculation={null}
      record={{ ...caseRecord(), stage: "Reconciled" }}
      stage="Requested"
    />,
  )
  expect(screen.getByText("Not calculated")).toBeTruthy()
  expect(screen.getByText("10.00 hrs")).toBeTruthy()
  view.rerender(
    <JourneyStageRecord {...props} aboveEa="$550.00" stage="Requested" />,
  )
  expect(screen.getByText("$550.00")).toBeTruthy()
  view.rerender(<JourneyStageRecord {...props} stage="Approved" />)
  expect(screen.getByText("November")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Review payroll cycle" }))
  expect(onOpen).toHaveBeenLastCalledWith("payroll")
  for (const stage of [
    "Submitted to HR",
    "Payroll Processing",
    "Paid",
    "Reconciled",
  ] as const) {
    view.rerender(<JourneyStageRecord {...props} stage={stage} />)
    expect(screen.getByText(`Saved history: ${stage}`)).toBeTruthy()
    if (stage !== "Submitted to HR") {
      fireEvent.click(
        screen.getByRole("button", { name: "Review payment & evidence" }),
      )
      expect(onOpen).toHaveBeenLastCalledWith("payment")
    }
  }
  view.rerender(
    <JourneyStageRecord {...props} record={caseRecord()} stage="Paid" />,
  )
  expect(view.container.textContent).toBe("")
})
test("journey navigation exposes only reached stages and expands the compact progress view", () => {
  const onView = vi.fn()
  const view = render(
    <JourneyProgress
      stage="Approved"
      viewedStage="Requested"
      showingCurrent={false}
      onView={onView}
    >
      <span>Current form</span>
    </JourneyProgress>,
  )
  fireEvent.click(screen.getByRole("button", { name: "View steps" }))
  expect(
    screen
      .getByRole("button", { name: "Hide steps" })
      .getAttribute("aria-expanded"),
  ).toBe("true")
  fireEvent.click(screen.getByRole("button", { name: /View Request stage/ }))
  expect(onView).toHaveBeenCalledWith("Requested")
  fireEvent.click(screen.getByRole("button", { name: "Hide steps" }))
  view.rerender(
    <JourneyProgress
      stage="unrecognised"
      viewedStage={null}
      showingCurrent
      onView={onView}
    >
      {null}
    </JourneyProgress>,
  )
  expect(screen.getByText("Stage unavailable")).toBeTruthy()
  view.rerender(
    <JourneyProgress
      stage="Reconciled"
      viewedStage={null}
      showingCurrent
      onView={onView}
    >
      {null}
    </JourneyProgress>,
  )
  expect(screen.getByText("6 of 6 complete")).toBeTruthy()
})
test.each(["action", "attention", "done", "waiting"] as const)(
  "next-step %s communicates the action and retains the current calculation summary",
  (tone) => {
    const onAction = vi.fn()
    const next: Next = {
      action: null,
      title: "Review next step",
      detail: "Check evidence",
      button: "Open evidence",
      target: "Paid",
      tone,
    }
    const view = render(
      <NextStep
        next={next}
        latest={calculationFixture()}
        stale={false}
        busy={false}
        onAction={onAction}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Open evidence" }))
    expect(onAction).toHaveBeenCalledOnce()
    expect(screen.getByText("$550.00")).toBeTruthy()
    view.rerender(
      <NextStep
        next={{ ...next, target: undefined }}
        latest={calculationFixture()}
        stale
        busy
        onAction={onAction}
      />,
    )
    expect(screen.getByText("Out of date")).toBeTruthy()
    expect(
      screen.getByRole("button", { name: "Working…" }).matches(":disabled"),
    ).toBe(true)
    view.rerender(
      <NextStep
        next={{ ...next, button: undefined, detail: "" }}
        latest={null}
        stale={false}
        busy={false}
        onAction={onAction}
      />,
    )
    expect(screen.queryByRole("button")).toBeNull()
  },
)
test.each([
  [0, 0, "0%"],
  [1, 3, "33.3%"],
  [5, 2, "100%"],
  [-1, 2, "0%"],
])(
  "breakdown count %s of %s links to the queue with a bounded share",
  (count, total, share) => {
    render(
      <InsightBreakdownList
        label="Age distribution"
        tone="age"
        total={Number(total)}
        items={[
          {
            key: "age",
            label: "Older cases",
            count: Number(count),
            href: "/?age=31%2B",
          },
        ]}
      />,
    )
    const link = screen.getByRole("link")
    expect(link.getAttribute("data-share")).toBe(share)
    expect(link.getAttribute("href")).toBe("/?age=31%2B")
    expect(link.getAttribute("aria-label")).toContain(`${count} of ${total}`)
  },
)
test("workspace tabs use callbacks for active filters and limit retained history navigation by permission", () => {
  const onShow = vi.fn()
  const view = render(
    <WorkspaceTabs
      active="all"
      counts={{ attention: null, all: 12 }}
      onShow={onShow}
    />,
  )
  fireEvent.click(screen.getByRole("button", { name: /Needs attention/ }))
  fireEvent.click(screen.getByRole("button", { name: /All/ }))
  expect(onShow.mock.calls.map((call) => call[0])).toEqual(["attention", "all"])
  expect(screen.queryByRole("link", { name: "Archived" })).toBeNull()
  vi.mocked(useOptionalAuth).mockReturnValue({
    identity: { capabilities: ["case_supervisor"] },
  } as ReturnType<typeof useOptionalAuth>)
  view.rerender(<WorkspaceTabs active="archived" />)
  expect(
    screen.getByRole("link", { name: "Archived" }).getAttribute("aria-current"),
  ).toBe("page")
  expect(
    within(screen.getByRole("group", { name: "Current work" })).getAllByRole(
      "link",
    ),
  ).toHaveLength(2)
})
