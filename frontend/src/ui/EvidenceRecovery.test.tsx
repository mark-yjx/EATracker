// @vitest-environment jsdom
import { useState } from "react"
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import EvidencePicker, {
  EvidenceList,
} from "./EvidencePicker.tsx"
import {
  listEvidence,
  uploadEvidence,
  type EvidenceFile,
} from "../api/evidence.ts"
import { ApiError } from "../api/http.ts"
import { deferred } from "../test/fixtures.ts"
vi.mock("../api/evidence.ts", () => ({
  listEvidence: vi.fn(),
  uploadEvidence: vi.fn(),
  evidencePreview: vi.fn(),
}))
const file: EvidenceFile = {
  id: "evidence",
  filename: "proof.png",
  media_type: "image/png",
  version: 2,
  size_bytes: 1024 * 1024,
  sha256: "sha",
  uploaded_at: "2026-11-14T00:00:00Z",
  uploaded_by_user_id: "ops",
}
const png = () => new File(["proof"], "proof.png", { type: "image/png" })
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(listEvidence).mockResolvedValue([])
  vi.mocked(uploadEvidence).mockResolvedValue(file)
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:proof")
      static revokeObjectURL = vi.fn()
    },
  )
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
function Picker({
  initial = [],
  busy,
}: {
  initial?: string[]
  busy?: (value: boolean) => void
}) {
  const [ids, setIds] = useState(initial)
  return (
    <>
      <EvidencePicker
        caseId={12}
        value={ids}
        onChange={setIds}
        onBusyChange={busy}
      />
      <output aria-label="Selection">{ids.join(",")}</output>
    </>
  )
}
async function ready() {
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Upload evidence files") as HTMLInputElement)
        .disabled,
    ).toBe(false),
  )
}
function drop(files: File[]) {
  fireEvent.drop(screen.getByLabelText("Evidence upload drop zone"), {
    dataTransfer: { types: ["Files"], files },
  })
}

test.each([
  new File([], "empty.pdf", { type: "application/pdf" }),
  new File(["x"], "bad.txt", { type: "text/plain" }),
  new File(["x"], "wrong.png", { type: "text/plain" }),
  Object.defineProperty(png(), "size", { value: 10 * 1024 * 1024 + 1 }),
])(
  "rejects invalid evidence before contacting the upload API: $name",
  async (incoming) => {
    render(<Picker />)
    await ready()
    drop([incoming])
    expect(screen.getByRole("alert").textContent).toContain(
      "must be a non-empty PDF, PNG or JPEG up to 10 MB",
    )
    expect(uploadEvidence).not.toHaveBeenCalled()
  },
)

test("accepts extension-only files and selects multiple uploads without duplicates", async () => {
  vi.mocked(uploadEvidence)
    .mockResolvedValueOnce(file)
    .mockResolvedValueOnce({
      ...file,
      id: "pdf",
      filename: "PROOF.PDF",
      media_type: "application/pdf",
    })
  render(<Picker initial={[file.id, file.id]} />)
  await ready()
  drop([new File(["image"], "proof.JPEG"), new File(["pdf"], "PROOF.PDF")])
  await screen.findByText("2 files uploaded and selected.")
  expect(screen.getByLabelText("Selection").textContent).toBe("evidence,pdf")
  expect(screen.getAllByText(/1.0 MB/)).toHaveLength(2)
})

test("rejects a multi-file selection that would exceed ten and ignores an empty drop", async () => {
  render(<Picker initial={Array.from({ length: 9 }, (_, i) => String(i))} />)
  await ready()
  drop([])
  expect(uploadEvidence).not.toHaveBeenCalled()
  drop([png(), png()])
  expect(screen.getByRole("alert").textContent).toContain(
    "Attach up to 10 files",
  )
  expect(uploadEvidence).not.toHaveBeenCalled()
})

test("drag-over advertises copy only for enabled file drops", async () => {
  render(<Picker />)
  await ready()
  const zone = screen.getByLabelText("Evidence upload drop zone")
  for (const [types, expected] of [
    [["Files"], "copy"],
    [["text/plain"], "none"],
  ] as const) {
    const transfer = { types, dropEffect: "" }
    fireEvent.dragOver(zone, { dataTransfer: transfer })
    expect(transfer.dropEffect).toBe(expected)
  }
  fireEvent.change(screen.getByLabelText("Upload evidence files"), {
    target: { files: null },
  })
  expect(uploadEvidence).not.toHaveBeenCalled()
})

test.each([new Error("List failed"), "unavailable"])(
  "shows list failures and recovers after refresh: %s",
  async (cause) => {
    vi.mocked(listEvidence)
      .mockRejectedValueOnce(cause)
      .mockResolvedValueOnce([file])
    render(<Picker />)
    expect((await screen.findByRole("alert")).textContent).toContain(
      cause instanceof Error ? cause.message : "Evidence could not be loaded.",
    )
    fireEvent.click(screen.getByText("Refresh evidence"))
    await screen.findByRole("checkbox")
    expect(screen.queryByRole("alert")).toBeNull()
  },
)

test.each([
  new ApiError(500, "FAILED", "Server failed", {}, undefined, {}),
  new ApiError(422, "INVALID", "Invalid file", {}, undefined, {}),
  new Error("Storage denied"),
  "unavailable",
])("handles uncertain and definite upload failures: %s", async (cause) => {
  vi.mocked(uploadEvidence).mockRejectedValue(cause)
  const busy = vi.fn()
  render(<Picker busy={busy} />)
  await ready()
  drop([png()])
  const message = (await screen.findByRole("alert")).textContent
  const uncertain = cause instanceof ApiError && cause.status >= 500
  expect(message).toContain(
    uncertain
      ? "outcome is uncertain"
      : cause instanceof Error
        ? cause.message
        : "The file could not be uploaded.",
  )
  await waitFor(() => {
    expect(
      (screen.getByLabelText("Upload evidence files") as HTMLInputElement)
        .disabled,
    ).toBe(uncertain)
    expect(busy).toHaveBeenLastCalledWith(uncertain)
  })
})

test.each(["resolve", "reject"] as const)(
  "aborts an outstanding evidence list and ignores a late %s",
  async (outcome) => {
    const pending = deferred<EvidenceFile[]>()
    vi.mocked(listEvidence).mockReturnValue(pending.promise)
    const view = render(<Picker />)
    const signal = vi.mocked(listEvidence).mock.calls[0][1]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (outcome === "resolve") pending.resolve([file])
      else pending.reject(new Error("late"))
      await pending.promise.catch(() => {})
    })
  },
)

test.each(["resolve", "reject"] as const)(
  "aborts uploads on unmount and ignores a late %s",
  async (outcome) => {
    const pending = deferred<EvidenceFile>()
    vi.mocked(uploadEvidence).mockReturnValue(pending.promise)
    const busy = vi.fn()
    const view = render(<Picker busy={busy} />)
    await ready()
    drop([png()])
    drop([png()])
    expect(uploadEvidence).toHaveBeenCalledTimes(1)
    const signal = vi.mocked(uploadEvidence).mock.calls[0][2]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    expect(busy).toHaveBeenLastCalledWith(false)
    await act(async () => {
      if (outcome === "resolve") pending.resolve(file)
      else pending.reject(new Error("late"))
      await pending.promise.catch(() => {})
    })
  },
)

test("attached evidence renders nothing for no IDs and warns when retained files are missing", async () => {
  const view = render(<EvidenceList caseId={12} ids={[]} />)
  expect(view.container.textContent).toBe("")
  expect(listEvidence).not.toHaveBeenCalled()
  vi.mocked(listEvidence).mockResolvedValue([
    file,
    { ...file, id: "unrelated", filename: "other.png" },
  ])
  view.rerender(<EvidenceList caseId={12} ids={[file.id, "missing"]} />)
  expect(screen.getByText("Loading attached evidence…")).toBeTruthy()
  await screen.findByText("proof.png")
  expect(screen.queryByText("other.png")).toBeNull()
  expect(screen.getByRole("alert").textContent).toContain(
    "Some attached evidence is unavailable",
  )
  vi.mocked(listEvidence).mockResolvedValue([
    file,
    { ...file, id: "missing", filename: "found.png" },
  ])
  fireEvent.click(screen.getByText("Retry evidence"))
  await screen.findByText("found.png")
  expect(screen.queryByRole("alert")).toBeNull()
})

test.each([new Error("Gone"), "unavailable"])(
  "attached evidence exposes recoverable read failures: %s",
  async (cause) => {
    vi.mocked(listEvidence)
      .mockRejectedValueOnce(cause)
      .mockResolvedValueOnce([file])
    render(<EvidenceList caseId={12} ids={[file.id]} />)
    expect((await screen.findByRole("alert")).textContent).toContain(
      cause instanceof Error ? cause.message : "Evidence is unavailable.",
    )
    fireEvent.click(screen.getByText("Retry evidence"))
    await screen.findByText("proof.png")
  },
)

test.each(["resolve", "reject"] as const)(
  "attached evidence ignores a late %s from the previous case",
  async (outcome) => {
    const pending = deferred<EvidenceFile[]>()
    vi.mocked(listEvidence)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce([])
    const view = render(<EvidenceList caseId={12} ids={[file.id]} />)
    const signal = vi.mocked(listEvidence).mock.calls[0][1]!
    view.rerender(<EvidenceList caseId={13} ids={[]} />)
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (outcome === "resolve") pending.resolve([file])
      else pending.reject(new Error("late"))
      await pending.promise.catch(() => {})
    })
    expect(view.container.textContent).toBe("")
  },
)
