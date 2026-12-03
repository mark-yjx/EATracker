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
import CommentEditor from "./CommentEditor.tsx"
import { uploadEvidence, type EvidenceFile } from "../api/evidence.ts"
import { ApiError } from "../api/http.ts"
import { DOCUMENT_MAX_BYTES } from "../api/documents.ts"
import { deferred } from "../test/fixtures.ts"
vi.mock("../api/evidence.ts", () => ({ uploadEvidence: vi.fn() }))
const id = "11111111-2222-3333-4444-555555555555"
const onError = vi.fn(),
  onUploading = vi.fn()
function Editor({
  value = "",
  support = "available",
  disabled = false,
  caseId = 12,
  maxLength = 4000,
}: {
  value?: string
  support?: "available" | "unavailable" | "checking"
  disabled?: boolean
  caseId?: number
  maxLength?: number
}) {
  const [text, setText] = useState(value)
  return (
    <CommentEditor
      caseId={caseId}
      value={text}
      onChange={setText}
      label="Synthetic note"
      attachments={support}
      disabled={disabled}
      onError={onError}
      onUploading={onUploading}
      maxLength={maxLength}
    />
  )
}
const area = () =>
  screen.getByRole("textbox", { name: "Synthetic note" }) as HTMLTextAreaElement
const pdf = () =>
  new File(["synthetic PDF"], "source.pdf", { type: "application/pdf" })
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(uploadEvidence).mockResolvedValue({ id } as EvidenceFile)
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    queueMicrotask(() => cb(0))
    return 0
  })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test.each([
  ["Bold", "**selected**"],
  ["Italic", "_selected_"],
  ["Code", "`selected`"],
  ["Link", "[selected](https://)"],
  ["Quote", "> selected"],
  ["Bulleted list", "- selected"],
  ["Numbered list", "1. selected"],
  ["Task list", "- [ ] selected"],
])(
  "%s wraps selected text and keeps the selection in the editor",
  async (label, expected) => {
    render(<Editor value="selected" />)
    area().setSelectionRange(0, 8)
    fireEvent.click(screen.getByRole("button", { name: label }))
    expect(area().value).toBe(expected)
    await waitFor(() =>
      expect(area().selectionEnd).toBeGreaterThan(area().selectionStart),
    )
  },
)

test.each([
  ["Bold", "**bold text**"],
  ["Italic", "_italic text_"],
  ["Code", "`code`"],
  ["Link", "[link text](https://)"],
])(
  "%s supplies a placeholder for an empty selection",
  async (label, expected) => {
    render(<Editor />)
    fireEvent.click(screen.getByRole("button", { name: label }))
    expect(area().value).toBe(expected)
  },
)

test("numbered formatting preserves preceding lines and adds one number per selected line", () => {
  render(<Editor value={"prefix\nfirst\nsecond"} />)
  area().setSelectionRange(7, 19)
  fireEvent.click(screen.getByRole("button", { name: "Numbered list" }))
  expect(area().value).toBe("prefix\n1. first\n2. second")
})

test("keyboard formatting respects modifiers, unrelated keys and maximum length", () => {
  render(<Editor value="text" maxLength={7} />)
  area().setSelectionRange(0, 4)
  fireEvent.keyDown(area(), { key: "b", ctrlKey: true })
  expect(onError).toHaveBeenCalledWith(
    "Keep this note within 7 characters, including formatting.",
  )
  expect(area().value).toBe("text")
  for (const keys of [
    { key: "i" },
    { key: "i", ctrlKey: true, altKey: true },
    { key: "i", ctrlKey: true, shiftKey: true },
    { key: "q", ctrlKey: true },
  ])
    fireEvent.keyDown(area(), keys)
  expect(area().value).toBe("text")
  fireEvent.keyDown(area(), { key: "i", ctrlKey: true })
  expect(area().value).toBe("_text_")
})

test("preview renders only retained text and an empty note stays explicitly empty", () => {
  render(<Editor />)
  fireEvent.click(screen.getByRole("tab", { name: "Preview" }))
  expect(screen.getByText("Nothing to preview.")).toBeTruthy()
  fireEvent.click(screen.getByRole("tab", { name: "Write" }))
  fireEvent.change(area(), { target: { value: "**Recorded**" } })
  fireEvent.click(screen.getByRole("tab", { name: "Preview" }))
  expect(screen.getByText("Recorded", { selector: "strong" })).toBeTruthy()
})

test("multiple files preserve earlier uploaded references and sanitize bracketed filenames", async () => {
  const view = render(<Editor value="Original note" />)
  area().setSelectionRange(13, 13)
  const png = new File(["image"], "image[1].PNG", { type: "image/png" })
  fireEvent.change(view.container.querySelector("input[type=file]")!, {
    target: { files: [pdf(), png] },
  })
  await waitFor(() => expect(uploadEvidence).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(area().value).not.toContain("Uploading"))
  expect(area().value).toContain(
    `Original note\n[source.pdf](evidence:${id}/v1)`,
  )
  expect(area().value).toContain(`![image1.PNG](evidence:${id}/v1)`)
  expect(onUploading.mock.calls.map((call) => call[0])).toEqual([1, 0, 1, 0])
})

test("drop and paste only upload file content and keep typing that happens during an upload", async () => {
  const pending = deferred<EvidenceFile>()
  vi.mocked(uploadEvidence).mockReturnValueOnce(pending.promise)
  const view = render(<Editor />)
  const root = view.container.querySelector(".comment-editor")!
  fireEvent.dragOver(root, { dataTransfer: { types: ["Files"] } })
  expect(root.classList.contains("is-dragging")).toBe(true)
  fireEvent.dragLeave(root)
  expect(root.classList.contains("is-dragging")).toBe(false)
  fireEvent.drop(root, { dataTransfer: { files: [pdf()] } })
  expect(area().value).toContain("Uploading source.pdf")
  fireEvent.change(area(), {
    target: { value: `${area().value}Typed while uploading` },
  })
  await act(async () => pending.resolve({ id } as EvidenceFile))
  expect(area().value).toContain("Typed while uploading")
  expect(area().value).toContain(`evidence:${id}/v1`)
  fireEvent.paste(area(), { clipboardData: { files: [pdf()] } })
  await waitFor(() => expect(uploadEvidence).toHaveBeenCalledTimes(2))
  fireEvent.paste(area(), { clipboardData: { files: [] } })
  fireEvent.drop(root, { dataTransfer: { files: [] } })
  fireEvent.dragOver(root, { dataTransfer: { types: ["text/plain"] } })
  expect(uploadEvidence).toHaveBeenCalledTimes(2)
})

test("unsupported and oversized attachments are rejected without writing a placeholder", async () => {
  const view = render(<Editor />)
  const huge = pdf()
  Object.defineProperty(huge, "size", { value: DOCUMENT_MAX_BYTES + 1 })
  fireEvent.change(view.container.querySelector("input[type=file]")!, {
    target: { files: [new File(["x"], "archive.zip"), huge] },
  })
  expect(onError.mock.calls.map((call) => call[0])).toEqual([
    "archive.zip: attach a PDF, PNG or JPEG file.",
    "source.pdf is larger than 10 MB.",
  ])
  expect(uploadEvidence).not.toHaveBeenCalled()
  expect(area().value).toBe("")
})

test.each([
  new ApiError(404, "NOT_FOUND", "Missing", {}, undefined, {}),
  new Error("Transport failed"),
  "unknown",
])(
  "failed uploads remove only their placeholder and retain the original note (%s)",
  async (cause) => {
    vi.mocked(uploadEvidence).mockRejectedValueOnce(cause)
    const view = render(<Editor value="Keep this" />)
    fireEvent.change(view.container.querySelector("input[type=file]")!, {
      target: { files: [pdf()] },
    })
    await waitFor(() => expect(onUploading).toHaveBeenLastCalledWith(0))
    expect(area().value).toContain("Keep this")
    expect(area().value).not.toContain("Uploading")
    expect(onError).toHaveBeenCalledOnce()
  },
)

test.each(["unavailable", "checking"] as const)(
  "%s attachments disable the picker and reject pasted files with an actionable error",
  async (support) => {
    render(<Editor support={support} />)
    expect(
      screen.getByRole("button", { name: "Attach files" }).matches(":disabled"),
    ).toBe(true)
    fireEvent.paste(area(), { clipboardData: { files: [pdf()] } })
    expect(onError).toHaveBeenCalledWith(
      "Attachments are unavailable. Refresh and check your access.",
    )
    expect(uploadEvidence).not.toHaveBeenCalled()
  },
)

test("disabled or missing-Case editors do not upload files", () => {
  const view = render(<Editor disabled />)
  fireEvent.drop(view.container.querySelector(".comment-editor")!, {
    dataTransfer: { files: [pdf()] },
  })
  expect(uploadEvidence).not.toHaveBeenCalled()
  view.rerender(<Editor caseId={0} />)
  fireEvent.paste(area(), { clipboardData: { files: [pdf()] } })
  expect(uploadEvidence).not.toHaveBeenCalled()
})

test("the attachment toolbar opens the file chooser without modifying the note", () => {
  const view = render(<Editor value="Existing text" />)
  const input =
    view.container.querySelector<HTMLInputElement>("input[type=file]")!
  const click = vi.spyOn(input, "click")
  fireEvent.click(screen.getByRole("button", { name: "Attach files" }))
  expect(click).toHaveBeenCalledOnce()
  expect(area().value).toBe("Existing text")
  expect(uploadEvidence).not.toHaveBeenCalled()
})

test("a simple editor without callback hooks still handles validation and attachment progress", async () => {
  const onChange = vi.fn()
  const view = render(
    <CommentEditor
      label="Plain note"
      value="text"
      onChange={onChange}
      caseId={12}
      attachments="available"
      maxLength={4}
    />,
  )
  const textarea = screen.getByRole("textbox", {
    name: "Plain note",
  }) as HTMLTextAreaElement
  textarea.setSelectionRange(0, 4)
  fireEvent.click(screen.getByRole("button", { name: "Bold" }))
  expect(onChange).not.toHaveBeenCalled()
  view.rerender(
    <CommentEditor
      label="Plain note"
      value=""
      onChange={onChange}
      caseId={12}
      attachments="available"
    />,
  )
  fireEvent.change(view.container.querySelector("input[type=file]")!, {
    target: { files: [pdf()] },
  })
  await waitFor(() => expect(uploadEvidence).toHaveBeenCalledOnce())
  await waitFor(() => expect(onChange).toHaveBeenCalled())
})
