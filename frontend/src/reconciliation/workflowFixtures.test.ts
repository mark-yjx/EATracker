import { expect, test } from "vitest"
import {
  createSyntheticWorkflow,
  sampleWorkspace,
  sampleDetails,
} from "./workflowFixtures.ts"
import { NetworkError } from "../api/http.ts"
const workflow = (changes = {}) =>
  createSyntheticWorkflow({
    actor: "reviewer",
    loseNextReply: false,
    changeSource: false,
    ...changes,
  })
const input = () => ({
  operation_id: "save-1",
  expected_draft_version: 1,
  draft_id: "private-draft-42",
  source_version: "source-v1",
  allocation_version: 1,
  lines: [{ case_id: 1, amount: "10.01", attribution: "Synthetic source" }],
  reason: "Reviewed source",
})

test("synthetic workspace returns isolated copies and advances its draft only with the current version", async () => {
  const service = workflow()
  const first = await service.workspace()
  first.source_version = "mutated-client-copy"
  expect((await service.workspace()).source_version).toBe("source-v1")
  const saved = await service.saveDraft(input())
  expect(saved.version).toBe(2)
  expect(saved.lines[0].amount).toBe("10.01")
  await expect(service.saveDraft(input())).rejects.toThrow("Draft changed")
  expect((await service.operation("save-1")).state).toBe("succeeded")
})

test("source change invalidates an old preview without discarding its draft", async () => {
  const service = workflow({ changeSource: true })
  const current = await service.workspace()
  expect(current.source_version).toBe("source-v2")
  expect(current.draft?.source_version).toBe("source-v1")
  await expect(service.preview(current.draft!)).rejects.toThrow(
    "Source changed",
  )
})

test.each(["1.001", "-1.00", "NaN", "1,000"])(
  "synthetic preview rejects unsupported precision %s",
  async (amount) => {
    const draft = sampleWorkspace().draft!
    draft.lines[0].amount = amount
    await expect(workflow().preview(draft)).rejects.toThrow(
      "Unsupported monetary precision",
    )
  },
)

test.each([
  ["0.01", "3599.99", true],
  ["3600", "0.00", true],
  ["3600.01", "-0.01", false],
  ["3601.01", "-1.01", false],
])(
  "synthetic preview keeps cent precision for amount %s",
  async (amount, remaining, allowed) => {
    const draft = sampleWorkspace().draft!
    draft.lines = [
      { case_id: 1, amount: amount as string, attribution: "Synthetic row" },
    ]
    const result = await workflow().preview(draft)
    expect(result.remaining.amount).toBe(remaining)
    expect(result.can_confirm).toBe(allowed)
    expect(result.issues.length).toBe(allowed ? 0 : 1)
  },
)

test("a lost synthetic confirmation can be recovered by the original operation ID", async () => {
  const service = workflow({ loseNextReply: true })
  const command = {
    operation_id: "confirm-1",
    preview_id: "preview-1",
    draft_id: "private-draft-42",
    expected_draft_version: 1,
  }
  await expect(service.confirm(command)).rejects.toBeInstanceOf(NetworkError)
  expect((await service.operation(command.operation_id)).state).toBe(
    "succeeded",
  )
  expect(
    (await service.confirm({ ...command, operation_id: "confirm-2" })).state,
  ).toBe("succeeded")
  expect((await service.operation("never-sent")).state).toBe("unknown")
})

test.each([
  "approve",
  "return_changes",
  "reject",
  "preserve_original",
  "withdraw",
] as const)(
  "synthetic %s decision remains versioned and recoverable",
  async (decision) => {
    const service = workflow()
    const outcome = await service.review({
      operation_id: "review-1",
      proposal_id: "proposal-42",
      expected_version: 1,
      decision,
      reason: "Recorded decision",
    })
    expect(outcome.state).toBe("succeeded")
    expect((await service.operation("review-1")).id).toBe("review-1")
    const proposals = (await service.workspace()).proposals
    expect(proposals[0].version).toBe(2)
    expect(proposals[0].decision_reason).toBe("Recorded decision")
  },
)

test.each(["editor", "submitter"])(
  "synthetic %s cannot independently approve their own work",
  async (actor) => {
    const service = workflow({ actor })
    for (const decision of ["approve", "preserve_original"] as const)
      await expect(
        service.review({
          operation_id: "review-1",
          proposal_id: "proposal-42",
          expected_version: 1,
          decision,
          reason: "Self review",
        }),
      ).rejects.toThrow("Independent reviewer required")
    expect((await service.workspace()).proposals[0].version).toBe(1)
  },
)

test("detailed synthetic evidence keeps money, attribution, timing and source findings separately visible", () => {
  const details = sampleDetails()
  expect(details.sections.map((section) => section.key)).toEqual([
    "identity",
    "money",
    "timing",
    "evidence",
  ])
  expect(details.sections[1].fields[0].status).toBe("accepted_difference")
  expect(details.sections[1].fields[0].actual).toBe("AUD 999.99")
})
