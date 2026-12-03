// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import type { WorkflowServices } from "../workflow.ts"
const root = vi.hoisted(() => ({ render: vi.fn(), create: vi.fn() }))
let services: WorkflowServices
vi.mock("react-dom/client", () => ({ createRoot: root.create }))
vi.mock("../AllocationPanel.tsx", () => ({
  default: (props: { services: WorkflowServices; actorId: string }) => {
    services = props.services
    return <p>Allocation actor: {props.actorId}</p>
  },
}))
beforeEach(() => {
  vi.resetModules()
  root.render.mockReset()
  root.create.mockReset().mockReturnValue(root)
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})
test("production build does not mount development allocation review", async () => {
  vi.stubEnv("DEV", false)
  await import("./main.tsx")
  expect(root.create).not.toHaveBeenCalled()
})
test("development review changes synthetic actor, date and failure scenarios without live requests", async () => {
  vi.stubEnv("DEV", true)
  await import("./main.tsx")
  const tree = root.render.mock.calls[0][0]
  root.create.mockImplementation(
    (
      await vi.importActual<typeof import("react-dom/client")>(
        "react-dom/client",
      )
    ).createRoot,
  )
  render(tree)
  expect(screen.getByText("Allocation actor: supervisor")).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Actor"), {
    target: { value: "editor" },
  })
  expect(screen.getByText("Allocation actor: editor")).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", { name: "Change source on next refresh" }),
  )
  const before = await services.workspace()
  const after = await services.workspace()
  expect(before.source_version).toBe(after.source_version)
  expect(before.source_version).not.toBe("source-v1")
  fireEvent.click(
    screen.getByRole("button", { name: "Lose next confirmation reply" }),
  )
  const draft = await services.saveDraft({
    operation_id: "draft",
    expected_draft_version: after.draft!.version,
    draft_id: after.draft!.id,
    source_version: after.source_version,
    allocation_version: after.allocation_version,
    lines: [],
    reason: "Synthetic",
  })
  const preview = await services.preview(draft)
  await expect(
    services.confirm({
      operation_id: "confirm",
      preview_id: preview.id,
      draft_id: draft.id,
      expected_draft_version: draft.version,
    }),
  ).rejects.toThrow()
  fireEvent.change(screen.getByLabelText("Business date (DD/MM/YYYY)"), {
    target: { value: "14/11/2026" },
  })
  expect(screen.getByText("API value: 2026-11-14")).toBeTruthy()
})
