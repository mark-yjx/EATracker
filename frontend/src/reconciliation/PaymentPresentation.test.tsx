// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import PaymentChoice from "./PaymentChoice.tsx"
import PaymentAssessmentCard from "./PaymentAssessmentCard.tsx"
import PaymentHelp from "./PaymentHelp.tsx"
import type { PaymentOption } from "../api/reconciliation.ts"
import type { PaymentAssessment } from "./assessment.ts"
const option = (
  id = "payment-1",
  patch: Partial<PaymentOption> = {},
): PaymentOption => ({
  payment_id: id,
  label: `Source ${id}`,
  workflow: {
    version: "phase3-v1",
    workspace: "/api/workspace",
    save_draft: "/api/draft",
    preview: "/api/preview",
    confirm: "/api/confirm",
    review: "/api/review",
    operations: "/api/operations",
  },
  ...patch,
})
const assessment = (
  patch: Partial<PaymentAssessment> = {},
): PaymentAssessment => ({
  state: "needs_action",
  reasons: [],
  freshness: "current",
  case_version: 1,
  comparison_version: 1,
  expected: { amount: "100.00", currency: "AUD" },
  actual: { amount: "90.00", currency: "AUD" },
  variance: { amount: "-10.00", currency: "AUD" },
  amount_basis: "above_ea",
  policy_version: 2,
  evaluated_at: "2026-11-14T00:00:00Z",
  next_action: null,
  ...patch,
})
afterEach(cleanup)
test.each(["allocated", "identifier", "reference", "none", undefined] as const)(
  "selected payment explains %s relationship without choosing another source",
  (relation) => {
    const selected = option("p1", {
      relation,
      reliable: true,
      source_name: "Ledger",
      row: "Row 2",
      payment_date: "2026-11-14",
      amount: { amount: "100", currency: "AUD" },
      available: { amount: "50", currency: "AUD" },
      allocated: { amount: "50", currency: "AUD" },
      amount_basis: "above_ea_supplement",
      reasons: ["Payment ID"],
      issues: ["Check chartfield"],
    })
    const select = vi.fn()
    render(
      <PaymentChoice
        options={[selected, option("other")]}
        selected={selected}
        caseId={12}
        onSelect={select}
        onRefresh={vi.fn()}
      />,
    )
    expect(screen.getByText("Ledger · Row 2")).toBeTruthy()
    expect(screen.getByText("Check chartfield")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Payment details" }))
    expect(
      screen
        .getByRole("button", { name: "Hide details" })
        .getAttribute("aria-expanded"),
    ).toBe("true")
    fireEvent.click(screen.getByRole("button", { name: "Hide details" }))
    fireEvent.click(
      screen.getByRole("button", { name: "Choose another payment" }),
    )
    expect(select).toHaveBeenCalledExactlyOnceWith("")
    expect(screen.getByRole("heading").textContent).toBe(
      relation === "allocated"
        ? "Payment allocated to this Case"
        : relation === "identifier"
          ? "Related payment"
          : "Selected payment",
    )
  },
)
test.each([null, "unknown", "legacy_basis"])(
  "payment facts retain absent or unfamiliar basis %s and unusable balance",
  (basis) => {
    const selected = option("p1", { amount_basis: basis, usable: false })
    render(
      <PaymentChoice
        options={[selected]}
        selected={selected}
        caseId={12}
        onSelect={vi.fn()}
        onRefresh={vi.fn()}
      />,
    )
    expect(screen.getByText("Not usable yet")).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: "Choose another payment" }),
    ).toBeNull()
    expect(document.body.textContent).toContain(
      basis === "legacy_basis" ? "legacy basis" : "Not stated",
    )
  },
)
test("related options show every source issue and choice forwards only the explicit payment identity", () => {
  const onSelect = vi.fn()
  const options = [
    option("one", { relation: "reference", issues: ["Source issue"] }),
    option("two", {
      relation: "identifier",
      reliable: false,
      source_name: "Ledger",
      issues: ["Issue 1", "Issue 2"],
    }),
  ]
  render(
    <PaymentChoice
      options={options}
      caseId={12}
      onSelect={onSelect}
      onRefresh={vi.fn()}
    />,
  )
  expect(
    screen.getByText(
      "2 payments relate to this Case. Compare them; none is chosen for you.",
    ),
  ).toBeTruthy()
  fireEvent.click(screen.getAllByRole("radio")[1])
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("two")
  expect(screen.getByText(/2 checks needed/)).toBeTruthy()
})
test("unlinked sources require deliberate search and selection, and empty results never auto-select", () => {
  const choose = vi.fn(),
    refresh = vi.fn(),
    follow = vi.fn()
  const options = Array.from({ length: 10 }, (_, i) =>
    option(String(i), {
      amount: i === 0 ? null : { amount: String(i), currency: "AUD" },
    }),
  )
  render(
    <PaymentChoice
      options={options}
      caseId={12}
      onSelect={choose}
      onRefresh={refresh}
      onFollowUp={follow}
    />,
  )
  fireEvent.click(
    screen.getByRole("button", { name: "Check for new evidence" }),
  )
  fireEvent.click(screen.getByRole("button", { name: "Record a follow-up" }))
  expect(refresh).toHaveBeenCalledOnce()
  expect(follow).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByText("Find another payment"))
  expect(screen.getByText("Showing 8 of 10. Refine the search.")).toBeTruthy()
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Source 9" },
  })
  expect(screen.getByText("1 payment")).toBeTruthy()
  fireEvent.click(screen.getByRole("radio"))
  expect(choose).toHaveBeenCalledExactlyOnceWith("9")
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "missing" },
  })
  expect(screen.getByText("0 payments")).toBeTruthy()
  expect(screen.queryByRole("radio")).toBeNull()
})
test("locked single related payment stays visible without enabling selection", () => {
  render(
    <PaymentChoice
      options={[option("p1", { relation: "identifier" })]}
      locked
      caseId={12}
      onSelect={vi.fn()}
      onRefresh={vi.fn()}
    />,
  )
  expect(
    screen.getByText(
      "One payment relates to this Case, but it needs checking before use.",
    ),
  ).toBeTruthy()
  expect(screen.getByRole("radio").matches(":disabled")).toBe(true)
})
test("not-yet-compared payment shows its stage reason without presenting a comparison", () => {
  render(
    <PaymentAssessmentCard
      value={assessment({
        state: "not_due",
        freshness: "not_compared",
        reasons: [
          {
            code: "stage",
            kind: "information",
            message: "Still awaiting approval",
          },
        ],
      })}
    />,
  )
  expect(
    screen.getByRole("heading", { name: "Awaiting payment stage" }),
  ).toBeTruthy()
  expect(screen.getByText("Still awaiting approval")).toBeTruthy()
  expect(screen.queryByText("$100.00")).toBeNull()
})
test.each(["no_open_exception", "not_due"] as const)(
  "clear current assessment %s retains basis and informational reasons",
  (state) => {
    render(
      <PaymentAssessmentCard
        value={assessment({
          state,
          reasons: [
            { code: "info", kind: "information", message: "Source checked" },
          ],
          amount_basis: state === "not_due" ? null : "above_ea",
        })}
      />,
    )
    fireEvent.click(screen.getByText("View assessment basis"))
    expect(screen.getByText("Source checked")).toBeTruthy()
    expect(document.body.textContent).toContain(
      state === "not_due" ? "Amount basis not established" : "Above EA",
    )
  },
)
test.each(["current", "stale", "pending", "zero", "unknown"] as const)(
  "assessment %s preserves freshness and never invents an available variance",
  (kind) => {
    const value = assessment({
      freshness: kind === "stale" ? "stale" : "current",
      actual:
        kind === "zero"
          ? { amount: "0.00", currency: "AUD" }
          : kind === "unknown"
            ? null
            : { amount: "90.00", currency: "AUD" },
      reasons: [
        { code: "action", kind: "action", message: "Review difference" },
        {
          code: "info",
          kind: "information",
          message: "Original source retained",
        },
      ],
      next_action: {
        code: "review",
        label: "Review source",
        href: "/cases/12",
      },
      amount_basis: "unrecognised",
    })
    render(<PaymentAssessmentCard value={value} pending={kind === "pending"} />)
    if (kind === "pending") {
      expect(
        screen.getByRole("heading", { name: "Refreshing payment evidence" }),
      ).toBeTruthy()
      expect(screen.queryByText("Review difference")).toBeNull()
    } else expect(screen.getByText("Next: Review source")).toBeTruthy()
    if (kind === "stale" || kind === "pending")
      expect(screen.queryByText("$90.00")).toBeNull()
    if (kind === "zero" || kind === "unknown")
      expect(screen.queryByText("Difference")).toBeNull()
    fireEvent.click(screen.getByText("Assessment basis and information"))
    expect(screen.getByText("Original source retained")).toBeTruthy()
  },
)
test("payment help remains open inside pointer/focus boundaries and dismisses outside", () => {
  render(
    <>
      <PaymentHelp title="Payment meaning">
        <a href="#source">Read source</a>
      </PaymentHelp>
      <button>Outside</button>
    </>,
  )
  const trigger = screen.getByRole("button", { name: "Payment meaning" }),
    root = trigger.parentElement!
  fireEvent.click(trigger)
  fireEvent.pointerDown(within(screen.getByRole("tooltip")).getByRole("link"))
  expect(screen.getByRole("tooltip")).toBeTruthy()
  fireEvent.keyDown(document, { key: "a" })
  fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }))
  expect(screen.queryByRole("tooltip")).toBeNull()
  fireEvent.focus(trigger)
  fireEvent.mouseEnter(root)
  fireEvent.blur(root, {
    relatedTarget: screen.getByRole("button", { name: "Outside" }),
  })
  expect(screen.getByRole("tooltip")).toBeTruthy()
  fireEvent.mouseLeave(root)
  expect(screen.queryByRole("tooltip")).toBeNull()
  trigger.focus()
  fireEvent.mouseEnter(root)
  fireEvent.mouseLeave(root)
  expect(screen.getByRole("tooltip")).toBeTruthy()
  fireEvent.blur(root, {
    relatedTarget: screen.getByRole("button", { name: "Outside" }),
  })
  expect(screen.queryByRole("tooltip")).toBeNull()
})
