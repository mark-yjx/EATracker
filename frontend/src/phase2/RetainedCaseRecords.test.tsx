// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import RetainedCaseRecords from "./RetainedCaseRecords.tsx"
import { listCalculations } from "../api/calculations.ts"
import { listEvidence, type EvidenceFile } from "../api/evidence.ts"
import { getCaseBlockers, type Blocker } from "../api/caseDetails.ts"
import { deferred } from "../test/fixtures.ts"
import { calculationFixture } from "../test/calculationFixture.ts"
vi.mock("../api/calculations.ts", async (original) => ({
  ...(await original<typeof import("../api/calculations.ts")>()),
  listCalculations: vi.fn(),
}))
vi.mock("../api/evidence.ts", () => ({
  listEvidence: vi.fn(),
  evidencePreview: vi.fn(),
}))
vi.mock("../api/caseDetails.ts", () => ({ getCaseBlockers: vi.fn() }))
const file: EvidenceFile = {
  id: "synthetic-evidence",
  version: 1,
  filename: "original.pdf",
  media_type: "application/pdf",
  size_bytes: 100,
  sha256: "a".repeat(64),
  uploaded_by_user_id: "operator",
  uploaded_at: "2026-11-13T00:00:00Z",
}
const blocker = (id: number, is_resolved: boolean): Blocker => ({
  id,
  case_id: 12,
  description: `Source issue ${id}`,
  created_by_user_id: "operator",
  created_at: "2026-11-13T00:00:00Z",
  updated_at: "2026-11-13T00:00:00Z",
  resolved_at: null,
  resolved_by_user_id: null,
  resolution_note: null,
  is_resolved,
  case_version: 1,
})
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(listEvidence).mockResolvedValue([])
  vi.mocked(listCalculations).mockResolvedValue([])
  vi.mocked(getCaseBlockers).mockResolvedValue([])
})
afterEach(cleanup)

test("empty retained records are reported only after all read endpoints respond", async () => {
  render(<RetainedCaseRecords caseId={12} />)
  expect(screen.getByText("Loading evidence…")).toBeTruthy()
  await screen.findByText("No evidence files recorded.")
  expect(screen.getByText("No calculations recorded.")).toBeTruthy()
  expect(screen.getByText("No blockers recorded.")).toBeTruthy()
  for (const api of [listEvidence, listCalculations, getCaseBlockers])
    expect(api).toHaveBeenCalledWith(12, expect.any(AbortSignal))
})

test("archive view preserves saved calculations, missing legacy metadata and every blocker submission", async () => {
  vi.mocked(listEvidence).mockResolvedValue([file])
  const first = calculationFixture(),
    second = {
      ...calculationFixture(),
      id: 3,
      calculation_version: 2,
      rule: null,
      inputs: {
        approved_hours: null,
        agreed_rate: null,
        work_start_date: null,
        work_end_date: null,
      },
      validation: {
        status: "invalid" as const,
        issues: [
          {
            code: "missing",
            field: null,
            severity: "error",
            message: "Rule was not supplied",
          },
        ],
      },
    }
  vi.mocked(listCalculations).mockResolvedValue([first, second])
  const third = {
    ...blocker(3, false),
    resolution_status: "changes_requested" as const,
    resolution_note: "**Review again**",
    note_format: "markdown" as const,
    resolution_entries: [
      {
        id: "entry-1",
        status: "pending_review",
        note: "Retained proposal",
        note_format: "plain" as const,
        evidence_reference: "Source 1",
        blocker_description: "Original issue",
        actor_user_id: "operator",
        review_of_id: null,
        created_at: "2026-11-13T00:00:00Z",
      },
      {
        id: "entry-2",
        status: "changes_requested",
        note: "Retained decision",
        note_format: "plain" as const,
        evidence_reference: "Source 1",
        blocker_description: "Original issue",
        actor_user_id: "reviewer",
        actor_name: "Supervisor",
        review_of_id: "entry-1",
        created_at: "2026-11-13T01:00:00Z",
      },
    ],
  }
  vi.mocked(getCaseBlockers).mockResolvedValue([
    blocker(1, false),
    blocker(2, true),
    third,
  ])
  render(<RetainedCaseRecords caseId={12} />)
  await screen.findByText("original.pdf")
  for (const text of [
    "EA-2026",
    "Rule was not supplied",
    "Retained proposal",
    "Retained decision",
    "Review again",
  ])
    expect(screen.getByText(text)).toBeTruthy()
  expect(
    screen.getByRole("region", { name: "Retained Case records" }).textContent,
  ).toContain("Not recorded / Not recorded")
})

test("independent source failures stay visible and retry re-reads every retained source", async () => {
  vi.mocked(listEvidence).mockRejectedValueOnce(
    new Error("Storage unavailable"),
  )
  vi.mocked(listCalculations).mockRejectedValueOnce("unknown")
  vi.mocked(getCaseBlockers).mockRejectedValueOnce(
    new Error("History unavailable"),
  )
  render(<RetainedCaseRecords caseId={12} />)
  await screen.findByText("Evidence: Storage unavailable")
  expect(screen.getAllByRole("alert")).toHaveLength(3)
  expect(screen.getByText("Calculations: Could not load records.")).toBeTruthy()
  expect(screen.queryByText("No evidence files recorded.")).toBeNull()
  fireEvent.click(
    screen.getByRole("button", { name: "Retry retained records" }),
  )
  await screen.findByText("No evidence files recorded.")
  expect(screen.queryByRole("alert")).toBeNull()
  expect(listEvidence).toHaveBeenCalledTimes(2)
})

test("moving to a different Case aborts all prior reads and ignores late records", async () => {
  const files = deferred<EvidenceFile[]>(),
    results = deferred<Awaited<ReturnType<typeof listCalculations>>>(),
    blockers = deferred<Blocker[]>()
  vi.mocked(listEvidence).mockReturnValueOnce(files.promise)
  vi.mocked(listCalculations).mockReturnValueOnce(results.promise)
  vi.mocked(getCaseBlockers).mockReturnValueOnce(blockers.promise)
  const view = render(<RetainedCaseRecords caseId={12} />)
  const signal = vi.mocked(listEvidence).mock.calls[0][1]!
  view.rerender(<RetainedCaseRecords caseId={13} />)
  await screen.findByText("No evidence files recorded.")
  await act(async () => {
    files.resolve([file])
    results.resolve([calculationFixture()])
    blockers.resolve([blocker(1, false)])
  })
  expect(signal.aborted).toBe(true)
  expect(screen.queryByText("original.pdf")).toBeNull()
  expect(screen.queryByText("Source issue 1")).toBeNull()
})
