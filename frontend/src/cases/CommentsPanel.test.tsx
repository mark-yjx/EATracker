// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import CommentsPanel from "./CommentsPanel.tsx"
import {
  addComment,
  editComment,
  listComments,
  listCommentVersions,
  setReaction,
  withdrawComment,
  type CaseComment,
  type CommentPage,
  type CommentVersion,
} from "../api/comments.ts"
import { listEvidence } from "../api/evidence.ts"
import { ApiError, NetworkError } from "../api/http.ts"
import {
  clearCommentDrafts,
  loadCommentDraft,
  saveCommentDraft,
} from "./commentDrafts.ts"

vi.mock("../api/comments.ts", async (original) => ({
  ...(await original<typeof import("../api/comments.ts")>()),
  addComment: vi.fn(),
  editComment: vi.fn(),
  listComments: vi.fn(),
  listCommentVersions: vi.fn(),
  setReaction: vi.fn(),
  withdrawComment: vi.fn(),
}))
vi.mock("../api/evidence.ts", () => ({ listEvidence: vi.fn() }))
// Real editor formatting and attachments are covered separately; these tests drive
// the controlled-value boundary to verify comment writes, versioning and recovery.
vi.mock("./CommentEditor.tsx", () => ({
  default: ({
    label,
    id,
    value,
    onChange,
    onError,
    onUploading,
  }: {
    label: string
    id?: string
    value: string
    onChange: (value: string) => void
    onError: (text: string) => void
    onUploading: (count: number) => void
  }) => (
    <>
      <textarea
        id={id}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <button type="button" onClick={() => onError("Attachment upload failed")}>
        Fail upload in {label}
      </button>
      <button type="button" onClick={() => onUploading(1)}>
        Start upload in {label}
      </button>
      <button type="button" onClick={() => onUploading(0)}>
        Finish upload in {label}
      </button>
    </>
  ),
}))

const comment = (id = 1, values: Partial<CaseComment> = {}): CaseComment => ({
  id,
  case_id: 12,
  body: `Original comment ${id}`,
  author_user_id: "user",
  author_display_name: "Synthetic Reviewer",
  created_at: "2026-11-13T01:02:03Z",
  updated_at: "2026-11-13T01:02:03Z",
  version: 1,
  is_edited: false,
  is_withdrawn: false,
  withdrawn_at: null,
  replaces_comment_id: null,
  replaced_by_comment_id: null,
  reactions: [],
  ...values,
})
const page = (
  items: CaseComment[] = [],
  extra: Partial<CommentPage> = {},
): CommentPage => ({
  items,
  total: items.length,
  limit: 25,
  offset: 0,
  ...extra,
})
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Read failed"
const apiError = (status: number, code = "ERROR", extra = {}, fields = {}) =>
  new ApiError(
    status,
    code,
    "Synthetic comment error",
    fields,
    undefined,
    extra,
  )
function pending<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  clearCommentDrafts()
  vi.mocked(listComments).mockResolvedValue(page([comment()]))
  vi.mocked(listEvidence).mockResolvedValue([])
  vi.mocked(addComment).mockImplementation(async (_, body, replaces) =>
    comment(2, { body, replaces_comment_id: replaces ?? null }),
  )
  vi.mocked(editComment).mockImplementation(async (_, id, version, body) =>
    comment(id, { body, version: version + 1, is_edited: true }),
  )
  vi.mocked(withdrawComment).mockImplementation(async (_, id) =>
    comment(id, { body: null, is_withdrawn: true, version: 2 }),
  )
})
afterEach(cleanup)
const renderPanel = (
  props: Partial<Parameters<typeof CommentsPanel>[0]> = {},
) =>
  render(
    <CommentsPanel id={12} userId="user" active message={message} {...props} />,
  )
const article = () =>
  screen.getByRole("article", { name: "Comment by Synthetic Reviewer" })
async function post(body = "Checked the source") {
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), {
    target: { value: body },
  })
  await userEvent.click(screen.getByRole("button", { name: "Post comment" }))
}
async function edit(body = "Corrected source reference") {
  await userEvent.click(
    within(article()).getByRole("button", { name: "Correct" }),
  )
  fireEvent.change(
    screen.getByRole("textbox", { name: "Correct your comment" }),
    { target: { value: body } },
  )
}

test("inactive panels defer reads and activating loads history and attachment capability", async () => {
  const view = renderPanel({ active: false })
  expect(listComments).not.toHaveBeenCalled()
  expect(listEvidence).not.toHaveBeenCalled()
  view.rerender(
    <CommentsPanel id={12} userId="user" active message={message} />,
  )
  await screen.findByText("Original comment 1")
  expect(listEvidence).toHaveBeenCalledExactlyOnceWith(
    12,
    expect.any(AbortSignal),
  )
})

test("loading errors stay distinct from an empty history and can be retried", async () => {
  const request = pending<CommentPage>()
  vi.mocked(listComments)
    .mockReturnValueOnce(request.promise)
    .mockResolvedValueOnce(page())
  vi.mocked(listEvidence).mockRejectedValueOnce(
    new Error("Attachment support unavailable"),
  )
  renderPanel()
  expect(screen.getByText("Loading comments…")).toBeTruthy()
  await act(async () => request.reject(new Error("History unavailable")))
  expect(screen.getByRole("alert").textContent).toContain("History unavailable")
  await userEvent.click(screen.getByRole("button", { name: "Retry comments" }))
  expect(await screen.findByText("No comments yet.")).toBeTruthy()
})

test("pagination starts at the latest page and loads earlier comments in order", async () => {
  vi.mocked(listComments)
    .mockResolvedValueOnce(page([comment()], { total: 27 }))
    .mockResolvedValueOnce(page([comment(3)], { total: 27, offset: 2 }))
    .mockRejectedValueOnce(new Error("Earlier page unavailable"))
    .mockResolvedValueOnce(page([comment(1), comment(2)], { total: 27 }))
  renderPanel()
  await screen.findByText("Original comment 3")
  expect(listComments).toHaveBeenNthCalledWith(
    2,
    12,
    25,
    2,
    expect.any(AbortSignal),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Show 2 earlier comments" }),
  )
  await screen.findByText("Earlier page unavailable")
  await userEvent.click(
    screen.getByRole("button", { name: "Show 2 earlier comments" }),
  )
  await screen.findByText("Original comment 1")
  expect(
    Array.from(document.querySelectorAll(".comment-body")).map(
      (item) => item.textContent,
    ),
  ).toEqual(["Original comment 1", "Original comment 2", "Original comment 3"])
  expect(listComments).toHaveBeenLastCalledWith(12, 2, 0)
})

test("posting trims the text, updates the thread and clears the retained draft", async () => {
  renderPanel()
  await screen.findByText("Original comment 1")
  await post("  Checked the source  ")
  expect(addComment).toHaveBeenCalledExactlyOnceWith(
    12,
    "Checked the source",
    undefined,
  )
  expect(await screen.findByText("Comment added.")).toBeTruthy()
  expect(
    screen.getByText("Checked the source", { selector: ".comment-body p" }),
  ).toBeTruthy()
  expect(
    (screen.getByRole("textbox", { name: "Comment" }) as HTMLTextAreaElement)
      .value,
  ).toBe("")
  expect(loadCommentDraft("user", 12)).toBeNull()
})

test("form submission validates empty and excessive text even when invoked directly", async () => {
  renderPanel()
  await screen.findByText("Original comment 1")
  const form = screen.getByRole("textbox", { name: "Comment" }).closest("form")!
  fireEvent.submit(form)
  expect(
    screen.getByText("Write a comment of 1 to 4000 characters."),
  ).toBeTruthy()
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), {
    target: { value: "x".repeat(4001) },
  })
  fireEvent.submit(form)
  expect(screen.getByText("Visible to your team · 4001 / 4000")).toBeTruthy()
  expect(addComment).not.toHaveBeenCalled()
})

test.each([new NetworkError(), apiError(500)])(
  "uncertain post %s preserves the draft until the refreshed history is reviewed",
  async (error) => {
    vi.mocked(addComment).mockRejectedValueOnce(error)
    renderPanel()
    await screen.findByText("Original comment 1")
    await post()
    await screen.findByText(/The result of that request is uncertain/)
    expect(
      screen.getByRole("button", { name: "Post comment" }).matches(":disabled"),
    ).toBe(true)
    await userEvent.click(
      screen.getByRole("button", { name: "Check latest comments" }),
    )
    await screen.findByText(
      "Review the latest comments before deciding whether to submit your draft again.",
    )
    expect(addComment).toHaveBeenCalledOnce()
    await userEvent.click(
      screen.getByRole("button", {
        name: "I reviewed the comments — keep my draft",
      }),
    )
    await userEvent.click(screen.getByRole("button", { name: "Post comment" }))
    expect(await screen.findByText("Comment added.")).toBeTruthy()
    expect(addComment).toHaveBeenCalledTimes(2)
  },
)

test("restored drafts require review and may be discarded without a write", async () => {
  saveCommentDraft({
    userId: "user",
    caseId: 12,
    body: "Recovered text",
    replacesCommentId: null,
    editCommentId: null,
    editVersion: null,
    editBody: "",
  })
  renderPanel()
  await screen.findByText(
    "Latest comments loaded. Check whether your comment appears before posting again.",
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Discard comment draft" }),
  )
  expect(
    (screen.getByRole("textbox", { name: "Comment" }) as HTMLTextAreaElement)
      .value,
  ).toBe("")
  expect(addComment).not.toHaveBeenCalled()
})

test("validation errors remain next to the composer and a correction retries the exact body", async () => {
  vi.mocked(addComment).mockRejectedValueOnce(
    apiError(422, "VALIDATION_ERROR", {}, {
      body: "Explain the operational context.",
    }),
  )
  renderPanel()
  await screen.findByText("Original comment 1")
  await post()
  expect(
    await screen.findByText("Explain the operational context."),
  ).toBeTruthy()
  await post("New complete context")
  expect(await screen.findByText("Comment added.")).toBeTruthy()
})

test("editing refuses unchanged and invalid text, supports cancellation and sends the expected version", async () => {
  renderPanel()
  await screen.findByText("Original comment 1")
  await edit("Original comment 1")
  await userEvent.click(screen.getByRole("button", { name: "Save correction" }))
  expect(screen.getByText("Change the text before saving.")).toBeTruthy()
  fireEvent.change(
    screen.getByRole("textbox", { name: "Correct your comment" }),
    { target: { value: "" } },
  )
  fireEvent.submit(
    screen
      .getByRole("textbox", { name: "Correct your comment" })
      .closest("form")!,
  )
  expect(
    screen.getByText("Write a comment of 1 to 4000 characters."),
  ).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Cancel edit" }))
  await edit()
  await userEvent.click(screen.getByRole("button", { name: "Save correction" }))
  expect(editComment).toHaveBeenCalledExactlyOnceWith(
    12,
    1,
    1,
    "Corrected source reference",
  )
  expect(
    await screen.findByText(
      "Comment corrected. The earlier text stays in its edit history.",
    ),
  ).toBeTruthy()
})

test.each([false, true])(
  "concurrent correction withdrawn=%s preserves the user draft and adopts the saved version",
  async (withdrawn) => {
    const current = comment(1, {
      version: 3,
      body: withdrawn ? null : "Latest saved text",
      is_withdrawn: withdrawn,
    })
    vi.mocked(editComment).mockRejectedValueOnce(
      apiError(409, "COMMENT_VERSION_CONFLICT", { current }),
    )
    renderPanel()
    await screen.findByText("Original comment 1")
    await edit("My retained correction")
    await userEvent.click(
      screen.getByRole("button", { name: "Save correction" }),
    )
    await screen.findByText(
      "A newer version was saved. Your draft is still here.",
    )
    if (withdrawn) {
      await userEvent.click(
        screen.getByRole("button", { name: "Use my draft as a new comment" }),
      )
      expect(
        (screen.getByRole("textbox", {
          name: "Comment",
        }) as HTMLTextAreaElement).value,
      ).toBe("My retained correction")
      await userEvent.click(
        screen.getByRole("button", { name: "Post replacement" }),
      )
      expect(addComment).toHaveBeenCalledWith(12, "My retained correction", 1)
    } else {
      await userEvent.click(
        screen.getByRole("button", {
          name: "Use latest version and keep my draft",
        }),
      )
      await userEvent.click(
        screen.getByRole("button", { name: "Save correction" }),
      )
      expect(editComment).toHaveBeenLastCalledWith(
        12,
        1,
        3,
        "My retained correction",
      )
    }
  },
)

test("withdrawal requires confirmation and a replacement retains both directions of attribution", async () => {
  renderPanel()
  await screen.findByText("Original comment 1")
  await userEvent.click(screen.getByRole("button", { name: "Withdraw" }))
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(withdrawComment).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole("button", { name: "Withdraw" }))
  await userEvent.click(
    screen.getByRole("button", { name: "Confirm withdraw" }),
  )
  expect(withdrawComment).toHaveBeenCalledExactlyOnceWith(12, 1, 1)
  await screen.findByText(
    "Comment withdrawn. Its earlier text stays in its edit history.",
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Write replacement" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Cancel replacement" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Write replacement" }),
  )
  fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), {
    target: { value: "Replaces the withdrawn text" },
  })
  await userEvent.click(
    screen.getByRole("button", { name: "Post replacement" }),
  )
  expect(await screen.findByText("Replacement comment added.")).toBeTruthy()
  expect(
    screen.getByRole("link", { name: "See replacement" }).getAttribute("href"),
  ).toBe("#comment-2")
  expect(
    screen
      .getByRole("link", { name: "Replacement for a withdrawn comment" })
      .getAttribute("href"),
  ).toBe("#comment-1")
})

test("withdrawal conflict requires refreshed comments and does not remove the saved text", async () => {
  vi.mocked(withdrawComment).mockRejectedValueOnce(apiError(409))
  renderPanel()
  await screen.findByText("Original comment 1")
  await userEvent.click(screen.getByRole("button", { name: "Withdraw" }))
  await userEvent.click(
    screen.getByRole("button", { name: "Confirm withdraw" }),
  )
  expect(
    await screen.findByText(
      "This comment changed. Refresh comments before deciding whether to withdraw it.",
    ),
  ).toBeTruthy()
  expect(screen.getByText("Original comment 1")).toBeTruthy()
  expect(screen.queryByRole("group", { name: "Confirm withdrawal" })).toBeNull()
})

test("version history exposes original, correction and withdrawal, and retries a failed read", async () => {
  vi.mocked(listComments).mockResolvedValue(
    page([comment(1, { version: 3, is_edited: true })]),
  )
  const versions = ["created", "edited", "withdrawn"].map(
    (kind, index): CommentVersion => ({
      version: index + 1,
      kind: kind as CommentVersion["kind"],
      body: kind === "withdrawn" ? null : `Saved version ${index + 1}`,
      actor_user_id: "user",
      actor_display_name: "Synthetic Reviewer",
      occurred_at: "2026-11-13T01:02:03Z",
    }),
  )
  const request = pending<CommentVersion[]>()
  vi.mocked(listCommentVersions)
    .mockReturnValueOnce(request.promise)
    .mockResolvedValueOnce(versions)
  renderPanel()
  await screen.findByText("Original comment 1")
  await userEvent.click(screen.getByRole("button", { name: "View versions" }))
  expect(screen.getByText("Loading versions…")).toBeTruthy()
  await act(async () => request.reject(new Error("Versions unavailable")))
  await userEvent.click(screen.getByRole("button", { name: "Retry" }))
  await screen.findByText("Saved version 1")
  expect(screen.getByText(/Correction 1/)).toBeTruthy()
  expect(screen.getByText(/Withdrawn ·/)).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Hide versions" }))
  await userEvent.click(screen.getByRole("button", { name: "View versions" }))
  expect(listCommentVersions).toHaveBeenCalledTimes(2)
})

test("reactions toggle exact keys, dismiss their picker, and report a failed reaction without altering text", async () => {
  vi.mocked(listComments).mockResolvedValue(
    page([
      comment(1, { reactions: [{ reaction: "+1", count: 2, reacted: true }] }),
    ]),
  )
  vi.mocked(setReaction)
    .mockResolvedValueOnce(comment(1, { reactions: [] }))
    .mockRejectedValueOnce(new Error("Reaction unavailable"))
  renderPanel()
  await screen.findByText("Original comment 1")
  await userEvent.click(
    screen.getByRole("button", { name: "Thumbs up: 2, including you" }),
  )
  expect(setReaction).toHaveBeenCalledWith(12, 1, "+1", false)
  await userEvent.click(screen.getByRole("button", { name: "Add reaction" }))
  fireEvent.keyDown(document, { key: "Escape" })
  expect(screen.queryByRole("group", { name: "Pick a reaction" })).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "Add reaction" }))
  fireEvent.mouseDown(document.body)
  expect(screen.queryByRole("group", { name: "Pick a reaction" })).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "Add reaction" }))
  await userEvent.click(screen.getByRole("button", { name: "Heart" }))
  expect(await screen.findByText("Reaction unavailable")).toBeTruthy()
  expect(setReaction).toHaveBeenLastCalledWith(12, 1, "heart", true)
  expect(screen.getByText("Original comment 1")).toBeTruthy()
})

test("read-only history allows retained versions but no composer, reactions or edits", async () => {
  vi.mocked(listComments).mockResolvedValue(
    page([
      comment(1, {
        author_display_name: null,
        is_withdrawn: true,
        body: null,
        withdrawn_at: "2026-11-13T02:00:00Z",
      }),
      comment(2, { author_user_id: "colleague", reactions: undefined }),
    ]),
  )
  renderPanel({ readOnly: true })
  await screen.findByText("Original comment 2")
  expect(screen.getByText("Unknown colleague (you)")).toBeTruthy()
  expect(screen.queryByRole("textbox")).toBeNull()
  expect(screen.queryByRole("button", { name: "Write replacement" })).toBeNull()
  expect(screen.queryByRole("button", { name: "Correct" })).toBeNull()
  expect(screen.queryByRole("button", { name: "Add reaction" })).toBeNull()
  expect(listEvidence).not.toHaveBeenCalled()
})

test.each([false, true])(
  "unmount aborts initial history (rejection=%s)",
  async (reject) => {
    const request = pending<CommentPage>()
    vi.mocked(listComments).mockReturnValueOnce(request.promise)
    const view = renderPanel()
    const signal = vi.mocked(listComments).mock.calls[0][3]!
    view.unmount()
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (reject) request.reject(new Error("Stale failure"))
      else request.resolve(page())
    })
    expect(screen.queryByText("Stale failure")).toBeNull()
  },
)

test("posting before history becomes available refreshes the saved comment without fabricating an empty page", async () => {
  vi.mocked(listComments)
    .mockRejectedValueOnce(new Error("History offline"))
    .mockResolvedValueOnce(page([comment(2, { body: "Saved before history" })]))
  renderPanel()
  await screen.findByText("History offline")
  await post("Saved before history")
  await screen.findByText("Saved before history", {
    selector: ".comment-body p",
  })
  expect(listComments).toHaveBeenCalledTimes(2)
  expect(addComment).toHaveBeenCalledOnce()
})

test("manual refresh replaces the visible history and withdrawn versions remain readable", async () => {
  vi.mocked(listComments)
    .mockResolvedValueOnce(page([comment()]))
    .mockResolvedValueOnce(
      page([
        comment(1, {
          body: null,
          is_withdrawn: true,
          author_display_name: null,
          version: 2,
        }),
      ]),
    )
  vi.mocked(listCommentVersions).mockResolvedValue([
    {
      version: 1,
      kind: "created",
      body: "Retained original",
      actor_user_id: "user",
      actor_display_name: null,
      occurred_at: "2026-11-13T01:02:03Z",
    },
  ])
  renderPanel()
  await screen.findByText("Original comment 1")
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByText("Comment withdrawn by author")
  await userEvent.click(screen.getByRole("button", { name: "View versions" }))
  await screen.findByText("Retained original")
  await userEvent.click(screen.getByRole("button", { name: "Hide versions" }))
  expect(screen.queryByText("Retained original")).toBeNull()
})

test.each([false, true])(
  "attachment failure is scoped to its editor and upload blocks submission (edit=%s)",
  async (editing) => {
    renderPanel()
    await screen.findByText("Original comment 1")
    if (editing) await edit()
    else
      fireEvent.change(screen.getByRole("textbox", { name: "Comment" }), {
        target: { value: "Valid text" },
      })
    const label = editing ? "Correct your comment" : "Comment"
    await userEvent.click(
      screen.getByRole("button", { name: `Fail upload in ${label}` }),
    )
    const editorForm = screen
      .getByRole("textbox", { name: label })
      .closest("form")!
    expect(within(editorForm).getByRole("alert").textContent).toContain(
      "Attachment upload failed",
    )
    await userEvent.click(
      screen.getByRole("button", { name: `Start upload in ${label}` }),
    )
    const submit = screen.getByRole("button", {
      name: editing ? "Save correction" : "Post comment",
    })
    expect(submit.matches(":disabled")).toBe(true)
    await userEvent.click(
      screen.getByRole("button", { name: `Finish upload in ${label}` }),
    )
    expect(submit.matches(":disabled")).toBe(false)
  },
)

test("pending and uncertain posts reject duplicate form submissions", async () => {
  const request = pending<CaseComment>()
  vi.mocked(addComment).mockReturnValue(request.promise)
  renderPanel()
  await screen.findByText("Original comment 1")
  await post()
  const form = screen.getByRole("textbox", { name: "Comment" }).closest("form")!
  fireEvent.submit(form)
  expect(addComment).toHaveBeenCalledOnce()
  await act(async () => request.reject(new NetworkError()))
  fireEvent.submit(form)
  expect(addComment).toHaveBeenCalledOnce()
  await userEvent.click(
    screen.getByRole("button", { name: "Check latest comments" }),
  )
  await screen.findByText(
    "Review the latest comments before deciding whether to submit your draft again.",
  )
  fireEvent.submit(form)
  expect(addComment).toHaveBeenCalledOnce()
})

test("pending edits reject duplicate submissions and version conflicts block further writes", async () => {
  const request = pending<CaseComment>()
  vi.mocked(editComment).mockReturnValue(request.promise)
  renderPanel()
  await screen.findByText("Original comment 1")
  await edit()
  const form = screen
    .getByRole("textbox", { name: "Correct your comment" })
    .closest("form")!
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(editComment).toHaveBeenCalledOnce()
  await act(async () =>
    request.reject(
      apiError(409, "COMMENT_VERSION_CONFLICT", {
        current: comment(1, { version: 2, body: "A newer edit" }),
      }),
    ),
  )
  fireEvent.submit(form)
  expect(editComment).toHaveBeenCalledOnce()
})

test("a reaction in flight prevents writes on a different comment", async () => {
  vi.mocked(listComments).mockResolvedValue(page([comment(), comment(2)]))
  const request = pending<CaseComment>()
  vi.mocked(setReaction).mockReturnValue(request.promise)
  renderPanel()
  await screen.findByText("Original comment 2")
  await userEvent.click(
    screen.getAllByRole("button", { name: "Add reaction" })[0],
  )
  await userEvent.click(screen.getByRole("button", { name: "Heart" }))
  await userEvent.click(
    screen.getAllByRole("button", { name: "Add reaction" })[1],
  )
  await userEvent.click(screen.getByRole("button", { name: "Heart" }))
  expect(setReaction).toHaveBeenCalledExactlyOnceWith(12, 1, "heart", true)
  await act(async () =>
    request.resolve(
      comment(1, {
        reactions: [{ reaction: "heart", count: 1, reacted: true }],
      }),
    ),
  )
})
