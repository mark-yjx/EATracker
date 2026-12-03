// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, test, vi } from "vitest"
import type { CaseAvailability, Phase2Services } from "./contracts.ts"
const observed = vi.hoisted(() => ({
  services: null as Phase2Services | null,
  change: null as ((value: CaseAvailability) => void) | null,
}))
vi.mock("./CaseAvailabilityPanel.tsx", () => ({
  default: ({
    value,
    services,
    onChange,
  }: {
    value: CaseAvailability
    services: Phase2Services
    onChange: (value: CaseAvailability) => void
  }) => {
    observed.services = services
    observed.change = onChange
    return <p>Case state: {value.state}</p>
  },
}))
vi.mock("./ReviewSettingsPanel.tsx", () => ({
  default: () => <p>Settings form boundary</p>,
}))
vi.mock("./ReviewDecisionPanel.tsx", () => ({
  default: ({ value }: { value: { decision: string } }) => (
    <p>Review decision: {value.decision}</p>
  ),
}))
import Phase2Preview from "./Phase2Preview.tsx"
afterEach(cleanup)
const signal = () => new AbortController().signal
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const services = () => observed.services!

test("preview starts read-only with unconfirmed business policy and explicit synthetic provenance", async () => {
  render(<Phase2Preview />)
  expect(screen.getByText(/Local preview with fictional data/)).toBeTruthy()
  expect(
    (await services().getAvailability(42, signal())).permissions.canDeprecate,
  ).toBe(false)
  expect((await services().getReviewConfiguration(signal())).confirmed).toBe(
    false,
  )
  await expect(
    services().deprecate(42, {
      expectedVersion: 1,
      submissionId: "synthetic-1",
      reason: "Review",
    }),
  ).rejects.toThrow("Permission denied")
  await expect(
    services().saveReviewConfiguration({
      expectedVersion: 1,
      submissionId: "synthetic-1",
      threshold: "10.00",
      reason: "Review",
    }),
  ).rejects.toThrow("Permission denied")
  expect((await services().getReviewEvaluation(42, signal())).decision).toBe(
    "pending_confirmation",
  )
})

test("explicit archive permission creates a new retained version and stale writes are rejected", async () => {
  render(<Phase2Preview />)
  change("Permission scenario", "executor")
  await expect(
    services().deprecate(42, {
      expectedVersion: 0,
      submissionId: "stale",
      reason: "Review",
    }),
  ).rejects.toThrow("Case changed")
  let saved!: CaseAvailability
  await act(async () => {
    saved = ((await services().deprecate(42, {
      expectedVersion: 1,
      submissionId: "valid",
      reason: "Duplicate source",
    })) as CaseAvailability)
    observed.change!(saved)
  })
  expect(saved.state).toBe("deprecated")
  expect(saved.version).toBe(2)
  expect(saved.originalStage).toBe("Approved")
  expect(saved.reason).toBe("Duplicate source")
  expect(screen.getByText(/Marked Archived: Duplicate source/)).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Reset preview" }))
  expect(screen.getByText("Case state: active")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Show Archived record" }))
  expect(screen.getByText("Case state: deprecated")).toBeTruthy()
})

test("confirmed policy fixture is editable only by its explicit administrator, with version and audit receipt", async () => {
  render(<Phase2Preview />)
  change("Permission scenario", "sysadmin")
  change("Rule scenario", "confirmed")
  await expect(
    services().saveReviewConfiguration({
      expectedVersion: 0,
      submissionId: "stale",
      threshold: "10.00",
      reason: "Review",
    }),
  ).rejects.toThrow("Settings changed")
  const saved = await services().saveReviewConfiguration({
    expectedVersion: 1,
    submissionId: "valid",
    threshold: "10.00",
    reason: "Review",
  })
  expect(saved.version).toBe(2)
  expect(saved.auditReference).toBe("preview-audit-2")
  expect(saved.threshold).toBe("10.00")
  expect(saved.currency).toBe("AUD")
  expect((await services().getReviewConfiguration(signal())).threshold).toBe(
    "10.00",
  )
  change("Server review decision", "required")
  expect(
    (await services().getReviewEvaluation(42, signal())).independentReviewer,
  ).toBe(true)
  change("Server review decision", "not_required")
  expect(
    (await services().getReviewEvaluation(42, signal())).independentReviewer,
  ).toBe(false)
})

test("simulated transport failures do not persist archive or settings writes", async () => {
  render(<Phase2Preview />)
  fireEvent.click(screen.getByLabelText("Simulate save failure"))
  await expect(
    services().deprecate(42, {
      expectedVersion: 1,
      submissionId: "failure",
      reason: "Review",
    }),
  ).rejects.toThrow("Simulated service failure")
  await expect(
    services().saveReviewConfiguration({
      expectedVersion: 1,
      submissionId: "failure",
      threshold: "10.00",
      reason: "Review",
    }),
  ).rejects.toThrow("Simulated save failure")
  expect((await services().getAvailability(42, signal())).state).toBe("active")
  expect((await services().getReviewConfiguration(signal())).version).toBe(1)
})
