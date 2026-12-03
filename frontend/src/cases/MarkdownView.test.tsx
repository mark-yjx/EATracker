// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import Markdown, { markdownText } from "./Markdown.tsx"
import { documentPage, listDocumentVersions } from "../api/documents.ts"
import { ApiError } from "../api/http.ts"
import { deferred } from "../test/fixtures.ts"
vi.mock("../api/documents.ts", () => ({
  documentPage: vi.fn(),
  listDocumentVersions: vi.fn(),
}))
vi.mock("./CommentAttachment.tsx", () => ({
  default: ({
    evidenceId,
    name,
    image,
  }: {
    evidenceId: string
    name: string
    image?: boolean
  }) => (
    <span data-evidence={evidenceId}>
      {image ? "Image" : "File"} attachment: {name}
    </span>
  ),
}))
const id = "11111111-2222-3333-4444-555555555555"
const document = `document:${id}/v2`
const evidence = `evidence:${id}/v1`
beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(documentPage).mockResolvedValue(new Blob(["synthetic page"]))
  vi.mocked(listDocumentVersions).mockResolvedValue([
    { version: 2, page_count: 2 },
  ] as Awaited<ReturnType<typeof listDocumentVersions>>)
  URL.createObjectURL = vi.fn(() => "blob:synthetic-page")
  URL.revokeObjectURL = vi.fn()
})
afterEach(cleanup)

test("markdown rendering preserves structure without promoting comment headings or fetching remote images", () => {
  const source =
    "# Heading\n\n**bold** _italic_ ~~removed~~ `code`  \nnext line\n\n> quoted\n\n1. first\n2. second\n\n- [x] checked\n- [ ] unchecked\n- plain\n\n---\n\n```\nretained code\n```\n\n[web](https://example.test/path) [mail](mailto:person@example.test)\n\n![Remote](https://example.test/image.png)"
  const view = render(<Markdown source={source} className="synthetic" />)
  expect(screen.queryByRole("heading")).toBeNull()
  expect(
    view.container.querySelectorAll(
      "strong,em,del,code,blockquote,hr,ol,ul,br",
    ),
  ).toHaveLength(10)
  expect(
    (screen.getByRole("checkbox", { name: "Done" }) as HTMLInputElement)
      .checked,
  ).toBe(true)
  expect(
    (screen.getByRole("checkbox", { name: "Not done" }) as HTMLInputElement)
      .checked,
  ).toBe(false)
  expect(
    screen
      .getByRole("link", { name: /^web.*opens in a new tab/ })
      .getAttribute("rel"),
  ).toContain("noopener")
  expect(
    screen.getByRole("link", { name: "mail" }).getAttribute("target"),
  ).toBeNull()
  expect(screen.queryByRole("img")).toBeNull()
  expect(
    screen.getByRole("link", { name: /Remote · example.test/ }),
  ).toBeTruthy()
  const plain = markdownText(source)
  for (const retained of [
    "Heading",
    "bold italic removed code",
    "quoted",
    "first\nsecond",
    "checked\nunchecked\nplain",
    "retained code",
    "Remote",
  ])
    expect(plain).toContain(retained)
  expect(plain).not.toContain("**")
})

test("private references without a Case context render labels without issuing private reads", () => {
  render(
    <Markdown
      source={`[Document](${document}) ![](${document}) [Evidence](${evidence}) ![](${evidence})`}
    />,
  )
  for (const name of ["Document", "Image", "Evidence", "Attachment"])
    expect(screen.getByText(name)).toBeTruthy()
  expect(documentPage).not.toHaveBeenCalled()
  expect(listDocumentVersions).not.toHaveBeenCalled()
})

test("evidence references retain identity for the separate authorised attachment component", () => {
  render(
    <Markdown
      caseId={12}
      source={`[Evidence](${evidence}) ![](${evidence})`}
    />,
  )
  expect(
    screen.getByText("File attachment: Evidence").getAttribute("data-evidence"),
  ).toBe(id)
  expect(screen.getByText("Image attachment: Attached image")).toBeTruthy()
})

test.each(["Receipt", ""])(
  "private image %s loads only its Case page, toggles size, and revokes its URL on unmount",
  async (alt) => {
    const view = render(
      <Markdown caseId={12} source={`![${alt}](${document})`} />,
    )
    expect(screen.getByRole("status").textContent).toBe(`Loading image ${alt}`)
    const button = await screen.findByRole("button", {
      name: `${alt || "Attached image"}, enlarge`,
    })
    expect(documentPage).toHaveBeenCalledWith(
      12,
      id,
      2,
      1,
      expect.any(AbortSignal),
    )
    fireEvent.click(button)
    expect(button.classList.contains("is-wide")).toBe(true)
    fireEvent.click(button)
    expect(button.classList.contains("is-wide")).toBe(false)
    view.unmount()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:synthetic-page")
  },
)

test.each([404, 500])(
  "private attachment HTTP %s is rendered as an unavailable attachment",
  async (status) => {
    vi.mocked(documentPage).mockRejectedValue(
      new ApiError(status, "ERROR", "Synthetic failure", {}, undefined, {}),
    )
    render(<Markdown caseId={12} source={`![Receipt](${document})`} />)
    expect(
      await screen.findByText(
        `${
          status === 404
            ? "Attachment not found on this case"
            : "Attachment unavailable"
        }: Receipt`,
      ),
    ).toBeTruthy()
  },
)

test("document preview discovers the retained version page count and navigates without loading other versions", async () => {
  render(<Markdown caseId={12} source={`[Letter](${document})`} />)
  expect(documentPage).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button", { name: "LetterPreview" }))
  await screen.findByText("Page 1 of 2")
  await screen.findByRole("img", { name: "Page 1" })
  expect(
    screen.getByRole("button", { name: "Previous" }).matches(":disabled"),
  ).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "Next" }))
  await screen.findByRole("img", { name: "Page 2" })
  expect(documentPage).toHaveBeenLastCalledWith(
    12,
    id,
    2,
    2,
    expect.any(AbortSignal),
  )
  expect(
    screen.getByRole("button", { name: "Next" }).matches(":disabled"),
  ).toBe(true)
  fireEvent.click(screen.getByRole("button", { name: "Previous" }))
  await screen.findByRole("img", { name: "Page 1" })
  fireEvent.click(screen.getByRole("button", { name: "LetterHide" }))
  expect(screen.queryByRole("img")).toBeNull()
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(3)
})

test.each(["missing", "error"] as const)(
  "unknown page metadata (%s) falls back to one private page",
  async (mode) => {
    if (mode === "missing")
      vi.mocked(listDocumentVersions).mockResolvedValue([])
    else
      vi.mocked(listDocumentVersions).mockRejectedValue(
        new Error("Metadata unavailable"),
      )
    render(<Markdown caseId={12} source={`[Letter](${document})`} />)
    fireEvent.click(screen.getByRole("button", { name: "LetterPreview" }))
    await screen.findByRole("img", { name: "Page 1" })
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull()
  },
)

test("private preview failures retain the file label and can be closed without discarding the note", async () => {
  vi.mocked(documentPage).mockRejectedValue(new Error("offline"))
  render(<Markdown caseId={12} source={`[Letter](${document})`} />)
  fireEvent.click(screen.getByRole("button", { name: "LetterPreview" }))
  await screen.findByText("Attachment unavailable")
  fireEvent.click(screen.getByRole("button", { name: "LetterHide" }))
  expect(screen.getByRole("button", { name: "LetterPreview" })).toBeTruthy()
})

test("closing a preview aborts pending data and ignores late page and metadata responses", async () => {
  const pending = deferred<Blob>(),
    meta = deferred<Awaited<ReturnType<typeof listDocumentVersions>>>()
  vi.mocked(documentPage).mockReturnValue(pending.promise)
  vi.mocked(listDocumentVersions).mockReturnValue(meta.promise)
  render(<Markdown caseId={12} source={`[Letter](${document})`} />)
  fireEvent.click(screen.getByRole("button", { name: "LetterPreview" }))
  const pageSignal = vi.mocked(documentPage).mock.calls[0][4]!,
    metaSignal = vi.mocked(listDocumentVersions).mock.calls[0][2]!
  fireEvent.click(screen.getByRole("button", { name: "LetterHide" }))
  await act(async () => {
    pending.resolve(new Blob(["late"]))
    meta.resolve([])
  })
  expect(pageSignal.aborted).toBe(true)
  expect(metaSignal.aborted).toBe(true)
  await waitFor(() => expect(URL.createObjectURL).not.toHaveBeenCalled())
})
