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
import PolicyDashboard from "./PolicyDashboard.tsx"
import PolicyEditor from "./PolicyEditor.tsx"
import type {
  Catalog,
  Kind,
  PolicyServices,
  Preview,
  Publication,
  Revision,
} from "./api.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import { ApiError } from "../api/http.ts"
import { deferred } from "../test/fixtures.ts"
vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    disabled,
  }: {
    label: string
    value: string
    onChange: (s: string) => void
    disabled?: boolean
  }) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  ),
}))
vi.mock("../ui/FilterSelect.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    options,
    disabled,
  }: {
    label: string
    value: string
    onChange: (s: string) => void
    options: { value: string; label: string }[]
    disabled?: boolean
  }) => (
    <label>
      {label}
      <select
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  ),
}))
const revision = (
  kind: Kind = "review",
  patch: Partial<Revision> = {},
): Revision => ({
  kind,
  version: 1,
  values:
    kind === "review"
      ? {
          kind,
          amount_basis: "absolute_variance",
          currency: "AUD",
          threshold: "100.00",
          boundary: "greater_than",
          confirmation_reference: "Original decision",
        }
      : kind === "late_payment"
        ? {
            kind,
            follow_up_after_days: 3,
            decision_reference: "Original decision",
          }
        : {
            kind,
            required_from_stage: "Approved",
            decision_reference: "Original decision",
          },
  reason: "Approved original",
  created_at: "2026-11-01T00:00:00Z",
  effective_at: "2026-11-01T00:00:00Z",
  changed_by_user_id: "admin",
  status: "effective",
  ...patch,
})
const catalog = (): Catalog => ({
  policies: ["review", "late_payment", "ps_code"].map((kind) =>
    revision(kind as Kind),
  ),
  latest_versions: { review: 1, late_payment: 1, ps_code: 1 },
  effective_versions: { review: 1, late_payment: 1, ps_code: 1 },
  scheduled: [],
  permissions: { can_edit: true },
})
const preview = (kind: Kind = "review"): Preview => ({
  id: "preview",
  draft_id: "draft",
  draft_version: 1,
  policy_kind: kind,
  expected_version: 1,
  before_values: revision(kind).values,
  proposed_values: revision(kind).values,
  preview_sha256: "a".repeat(64),
  reason: "Approved change",
  created_at: "2026-11-14T00:00:00Z",
  expires_at: "2099-11-14T00:00:00Z",
  effective_at: null,
  impact: {
    affected_count: 0,
    affected_open_cases: [],
    basis: "rule_state_change",
    evaluated_at: "2026-11-14T00:00:00Z",
    completed_cases_changed: false,
  },
})
const services = (): PolicyServices => ({
  catalog: vi.fn().mockResolvedValue(catalog()),
  history: vi.fn().mockResolvedValue([revision()]),
  preview: vi
    .fn()
    .mockImplementation(async (id, input) => ({
      ...preview(input.values.kind),
      draft_id: id,
      draft_version: input.expected_draft_version + 1,
      proposed_values: input.values,
      effective_at: input.effective_at,
    })),
  readPreview: vi.fn().mockResolvedValue(preview()),
  publish: vi
    .fn()
    .mockImplementation(async (id, input) => ({
      submission_id: input.submission_id,
      preview_id: id,
      policy_kind: "review",
      version: 2,
      effective_at: "2026-11-14T00:00:00Z",
      created_at: "2026-11-14T00:00:00Z",
    })),
})
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const inspect = () =>
  fireEvent.submit(screen.getByRole("form", { name: "Edit policy draft" }))
const key = "donut.policy-publication.v1:scope:review"
function editor(
  kind: Kind = "review",
  api = services(),
  extra: Record<string, unknown> = {},
) {
  const onPublished = vi.fn(),
    onClose = vi.fn(),
    onReload = vi.fn().mockResolvedValue(undefined),
    onDraftState = vi.fn()
  const props = {
    current: revision(kind),
    latestVersion: 1,
    scope: "scope",
    services: api,
    onPublished,
    onClose,
    onReload,
    onDraftState,
    ...extra,
  }
  const view = render(<PolicyEditor {...props} />)
  return { view, props, api, onClose, onReload, onDraftState, onPublished }
}
async function checked(api = services()) {
  const result = editor("review", api)
  change("Reason for change", "Approved change")
  inspect()
  await screen.findByRole("region", { name: "Exact policy change" })
  fireEvent.click(screen.getByRole("checkbox"))
  return result
}
const confirm = () =>
  fireEvent.click(screen.getByRole("button", { name: "Confirm change" }))
beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  vi.mocked(useOptionalAuth).mockReturnValue(null)
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    queueMicrotask(() => callback(0))
    return 1
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test("an unedited policy can close without retaining a draft", () => {
  const result = editor()
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(result.onClose).toHaveBeenCalledWith(false)
  expect(result.onDraftState).toHaveBeenCalledWith("review", false)
})
test.each([
  "",
  "{broken",
  "{}",
  JSON.stringify({
    previewId: "p",
    input: { submission_id: "s", preview_sha256: "hash", confirmed: false },
  }),
])(
  "invalid recovery storage blocks publication without guessing its identity: %s",
  (raw) => {
    if (raw) localStorage.setItem(key, raw)
    const result = editor()
    if (raw) {
      expect(screen.getByRole("alert").textContent).toContain(
        "storage is unavailable or invalid",
      )
      inspect()
      expect(result.api.preview).not.toHaveBeenCalled()
    } else {
      expect(screen.queryByRole("alert")).toBeNull()
    }
  },
)
test("blocked browser storage fails closed before a draft can be checked", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("disabled")
  })
  const result = editor()
  expect(screen.getByRole("alert").textContent).toContain(
    "storage is unavailable",
  )
  inspect()
  expect(result.api.preview).not.toHaveBeenCalled()
})
test.each(["reason", "basis", "boundary", "currency", "amount", "reference"])(
  "review policy validates required %s before requesting a preview",
  (field) => {
    const result = editor()
    if (field !== "reason") change("Reason for change", "Approved")
    if (field === "basis") change("Amount basis", "")
    if (field === "boundary") change("Boundary", "")
    if (field === "currency") change("Currency", "a")
    if (field === "amount") change("Threshold amount", "0")
    if (field === "reference") change("Decision reference", "")
    inspect()
    expect(screen.getByRole("alert")).toBeTruthy()
    expect(result.api.preview).not.toHaveBeenCalled()
  },
)
test("review policy edits preserve exact amount basis, boundary, uppercase currency and decision reference", async () => {
  const result = editor()
  change("Amount basis", "actual_payment_amount")
  change("Boundary", "greater_than_or_equal")
  change("Currency", "usd")
  change("Threshold amount", "200.01")
  change("Decision reference", "Approved new basis")
  change("Reason for change", "Approved")
  inspect()
  await screen.findByText("Review before confirming")
  expect(result.api.preview).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      values: expect.objectContaining({
        amount_basis: "actual_payment_amount",
        boundary: "greater_than_or_equal",
        currency: "USD",
        threshold: "200.01",
        confirmation_reference: "Approved new basis",
      }),
    }),
  )
  expect(screen.getByText("No open Cases are affected.")).toBeTruthy()
})
test.each(["", "-1", "366", "1.5"])(
  "delayed-payment policy rejects invalid days %s",
  (days) => {
    const result = editor("late_payment")
    change("Follow-up after days", days)
    change("Reason for change", "Approved")
    inspect()
    expect(screen.getByRole("alert").textContent).toBe(
      "⚠️Enter 0–365 Sydney calendar days.",
    )
    expect(result.api.preview).not.toHaveBeenCalled()
  },
)
test.each(["", "  Approved date policy  "])(
  "delayed-payment policy sends zero days and optional reference %s",
  async (reference) => {
    const result = editor("late_payment")
    change("Follow-up after days", "0")
    change("Decision reference", reference)
    change("Reason for change", "Approved")
    inspect()
    await screen.findByText("Review before confirming")
    expect(result.api.preview).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        values: {
          kind: "late_payment",
          follow_up_after_days: 0,
          ...(reference ? { decision_reference: reference.trim() } : {}),
        },
      }),
    )
  },
)
test("PS policy requires a decision reference and supports explicitly optional stage", async () => {
  const result = editor("ps_code")
  change("Decision reference", "")
  change("Reason for change", "Approved")
  inspect()
  expect(screen.getByRole("alert").textContent).toContain(
    "authorised decision reference",
  )
  change("Decision reference", "Approved optional PS code")
  change("Required from stage", "")
  inspect()
  await screen.findByText("Review before confirming")
  expect(result.api.preview).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      values: {
        kind: "ps_code",
        required_from_stage: null,
        decision_reference: "Approved optional PS code",
      },
    }),
  )
})
test("scheduled policy validates the date, then permits switching back to immediate confirmation", async () => {
  const result = editor()
  change("Reason for change", "Approved")
  fireEvent.click(screen.getByText("Schedule for later"))
  inspect()
  expect(screen.getByRole("alert")).toBeTruthy()
  change("Effective date and time", "2000-01-01T12:00")
  inspect()
  expect(screen.getByRole("alert").textContent).toContain("future")
  change("Effective date and time", "2099-12-01T12:30")
  inspect()
  await screen.findByText("Review before confirming")
  expect(result.api.preview).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      effective_at: expect.stringContaining("2099-12-01"),
    }),
  )
  fireEvent.click(screen.getByText("Back to draft"))
  fireEvent.click(screen.getByText("When confirmed"))
  inspect()
  await screen.findByText("Review before confirming")
  expect(result.api.preview).toHaveBeenLastCalledWith(
    expect.any(String),
    expect.objectContaining({ expected_draft_version: 1, effective_at: null }),
  )
})
test.each(["id", "kind", "version", "unknown", "error"])(
  "a mismatching or failed %s preview is rejected and the next draft gets a new identity",
  async (fault) => {
    const api = services()
    const normal = vi.mocked(api.preview).getMockImplementation()!
    vi.mocked(api.preview).mockImplementationOnce(async (id, input) => {
      if (fault === "unknown") throw null
      if (fault === "error") throw new Error("Preview unavailable")
      return {
        ...(await normal(id, input)),
        ...(fault === "id"
          ? { draft_id: "different" }
          : fault === "kind"
            ? { policy_kind: "ps_code" as const }
            : { expected_version: 8 }),
      }
    })
    editor("review", api)
    change("Reason for change", "Approved")
    inspect()
    await screen.findByRole("alert")
    const original = vi.mocked(api.preview).mock.calls[0][0]
    inspect()
    await screen.findByText("Review before confirming")
    expect(vi.mocked(api.preview).mock.calls[1][0]).not.toBe(original)
    expect(api.publish).not.toHaveBeenCalled()
  },
)
test("preview and publication ignore rapid duplicate actions while their result is pending", async () => {
  const api = services(),
    pending = deferred<Preview>()
  vi.mocked(api.preview).mockImplementation((id) =>
    pending.promise.then((value) => ({ ...value, draft_id: id })),
  )
  const result = editor("review", api)
  change("Reason for change", "Approved")
  inspect()
  inspect()
  expect(api.preview).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(result.onClose).not.toHaveBeenCalled()
  await act(async () => pending.resolve(preview()))
  fireEvent.click(screen.getByRole("checkbox"))
  const publication = deferred<Publication>()
  vi.mocked(api.publish).mockImplementation((id, input) =>
    publication.promise.then((value) => ({
      ...value,
      preview_id: id,
      submission_id: input.submission_id,
    })),
  )
  confirm()
  fireEvent.click(screen.getByRole("button", { name: /Confirming/ }))
  expect(api.publish).toHaveBeenCalledOnce()
  await act(async () =>
    publication.resolve({
      preview_id: "preview",
      submission_id: "s",
      policy_kind: "review",
      version: 2,
      effective_at: "2026-11-14T00:00:00Z",
      created_at: "2026-11-14T00:00:00Z",
    }),
  )
  await screen.findByText("Policy change recorded")
  fireEvent.click(screen.getByText("Done"))
  expect(result.onClose).toHaveBeenCalledWith(false)
})
test.each(["preview", "submission", "kind"])(
  "a mismatched publication %s receipt remains recoverable under the same operation",
  async (mismatch) => {
    const api = services()
    vi.mocked(api.publish).mockImplementation(async (id, input) => ({
      preview_id: mismatch === "preview" ? "foreign" : id,
      submission_id:
        mismatch === "submission" ? "foreign" : input.submission_id,
      policy_kind: mismatch === "kind" ? "ps_code" : "review",
      version: 2,
      effective_at: "2026-11-14T00:00:00Z",
      created_at: "2026-11-14T00:00:00Z",
    }))
    await checked(api)
    confirm()
    await screen.findByText(/publication outcome is unknown/)
    expect(localStorage.getItem(key)).toBeTruthy()
    expect(screen.getByText("Recover original confirmation")).toBeTruthy()
  },
)
test.each([
  ["timeout", 408, "TIMEOUT"],
  ["idempotency", 409, "IDEMPOTENCY_CONFLICT"],
  ["already_published", 409, "PREVIEW_ALREADY_PUBLISHED"],
  ["server", 500, "FAILED"],
] as const)(
  "%s publication response retains its original idempotency key",
  async (_name, status, code) => {
    const api = services()
    vi.mocked(api.publish).mockRejectedValue(
      new ApiError(status, code, "Unavailable", {}, undefined, {}),
    )
    await checked(api)
    confirm()
    await screen.findByText(/publication outcome is unknown/)
    const stored = JSON.parse(localStorage.getItem(key)!)
    expect(stored.input).toEqual(vi.mocked(api.publish).mock.calls[0][1])
  },
)
test.each(["kind", "hash"])(
  "recovery refuses mismatched retained preview %s before another publication request",
  async (mismatch) => {
    localStorage.setItem(
      key,
      JSON.stringify({
        previewId: "preview",
        input: {
          submission_id: "same-operation",
          preview_sha256: "a".repeat(64),
          confirmed: true,
        },
      }),
    )
    const api = services()
    vi.mocked(api.readPreview).mockResolvedValue({
      ...preview(),
      ...(mismatch === "kind"
        ? { policy_kind: "ps_code" as const }
        : { preview_sha256: "b".repeat(64) }),
    })
    editor("review", api)
    fireEvent.click(screen.getByText("Recover original confirmation"))
    await screen.findByText(/publication outcome is unknown/)
    expect(api.publish).not.toHaveBeenCalled()
    expect(localStorage.getItem(key)).toBeTruthy()
  },
)
test("a stale recovered preview is cleared only after definite rejection and requires a fresh read", async () => {
  localStorage.setItem(
    key,
    JSON.stringify({
      previewId: "preview",
      input: {
        submission_id: "same-operation",
        preview_sha256: "a".repeat(64),
        confirmed: true,
      },
    }),
  )
  const api = services()
  vi.mocked(api.publish).mockRejectedValue(
    new ApiError(
      409,
      "POLICY_PREVIEW_STALE",
      "Source changed",
      {},
      undefined,
      {},
    ),
  )
  const result = editor("review", api)
  fireEvent.click(screen.getByText("Recover original confirmation"))
  await screen.findByText(/Source changed/)
  expect(localStorage.getItem(key)).toBeNull()
  expect(screen.getByText("Check change").closest("button")).toHaveProperty(
    "disabled",
    true,
  )
  fireEvent.click(screen.getByText("Reload current rules"))
  await waitFor(() => expect(result.onReload).toHaveBeenCalledOnce())
  await waitFor(() =>
    expect(screen.getByText("Check change").closest("button")).toHaveProperty(
      "disabled",
      false,
    ),
  )
})
test("a hidden draft remains mounted but renders no dialog until reopened", () => {
  const result = editor("review", services(), { open: false })
  expect(screen.queryByRole("dialog")).toBeNull()
  result.view.rerender(<PolicyEditor {...result.props} open />)
  expect(screen.getByRole("dialog")).toBeTruthy()
})
test("expired previews disable confirmation as time advances", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
  vi.setSystemTime(new Date("2026-11-14T00:00:00Z"))
  const api = services(),
    normal = vi.mocked(api.preview).getMockImplementation()!
  vi.mocked(api.preview).mockImplementation(async (id, input) => ({
    ...(await normal(id, input)),
    expires_at: "2026-11-14T00:00:01Z",
  }))
  await checked(api)
  act(() => vi.advanceTimersByTime(1000))
  expect(screen.getByText(/This preview expired/)).toBeTruthy()
  expect(screen.getByText("Confirm change").closest("button")).toHaveProperty(
    "disabled",
    true,
  )
})

async function dashboard(api = services()) {
  const view = render(<PolicyDashboard services={api} admin scope="scope" />)
  await screen.findByText("AUD 100.00")
  return { api, view }
}
test.each([null, new Error("Catalog offline")])(
  "catalog error can refresh without inventing current rules",
  async (cause) => {
    const api = services()
    vi.mocked(api.catalog).mockRejectedValueOnce(cause)
    render(<PolicyDashboard services={api} admin />)
    await screen.findByRole("alert")
    fireEvent.click(screen.getByLabelText("Refresh policies"))
    await screen.findByText("AUD 100.00")
  },
)
test.each(["resolve", "reject"] as const)(
  "unmounted catalog ignores late %s",
  async (outcome) => {
    const api = services(),
      pending = deferred<Catalog>()
    vi.mocked(api.catalog).mockReturnValue(pending.promise)
    const view = render(<PolicyDashboard services={api} />)
    view.unmount()
    await act(async () => {
      if (outcome === "resolve") pending.resolve(catalog())
      else pending.reject("late")
      await pending.promise.catch(() => {})
    })
  },
)
test.each([null, new Error("History offline")])(
  "history failures can retry without switching policy",
  async (cause) => {
    const api = services()
    vi.mocked(api.history).mockRejectedValueOnce(cause)
    await dashboard(api)
    fireEvent.click(screen.getByRole("tab", { name: "Change history" }))
    await screen.findByRole("alert")
    fireEvent.click(screen.getByText("Retry history"))
    await screen.findByLabelText("View policy version 1")
  },
)
test.each(["resolve", "reject"] as const)(
  "history ignores late %s after switching back to rules",
  async (outcome) => {
    const api = services(),
      pending = deferred<Revision[]>()
    vi.mocked(api.history).mockReturnValue(pending.promise)
    await dashboard(api)
    fireEvent.click(screen.getByRole("tab", { name: "Change history" }))
    const signal = vi.mocked(api.history).mock.calls[0][2]!
    fireEvent.click(screen.getByRole("tab", { name: "Current rules" }))
    expect(signal.aborted).toBe(true)
    await act(async () => {
      if (outcome === "resolve") pending.resolve([revision()])
      else pending.reject("late")
      await pending.promise.catch(() => {})
    })
    expect(screen.queryByRole("alert")).toBeNull()
  },
)
test("history filters search all retained fields and clear filters without changing saved data", async () => {
  const api = services()
  vi.mocked(api.history).mockResolvedValue([
    revision(),
    revision("review", {
      version: 2,
      status: "superseded",
      reason: null,
      created_at: null,
      effective_at: null,
      changed_by_user_id: null,
    }),
  ])
  await dashboard(api)
  fireEvent.click(screen.getByLabelText("History: Difference review"))
  await screen.findByLabelText("View policy version 2")
  change("Version status", "superseded")
  expect(screen.queryByLabelText("View policy version 1")).toBeNull()
  change("Search loaded history", "missing")
  expect(screen.getByText("No matching versions")).toBeTruthy()
  fireEvent.click(screen.getByText("Clear filters"))
  expect(screen.getByLabelText("View policy version 1")).toBeTruthy()
  fireEvent.click(screen.getByLabelText("View policy version 2"))
  await screen.findByText("Not recorded in the original revision.")
  fireEvent.click(screen.getByText("Done"))
  change("Policy history", "ps_code")
  await waitFor(() =>
    expect(api.history).toHaveBeenLastCalledWith(
      "ps_code",
      0,
      expect.any(AbortSignal),
    ),
  )
})
test("empty history, cross-policy shortcut and scheduled rule details remain readable", async () => {
  const api = services(),
    data = catalog()
  data.scheduled = [
    revision("ps_code", {
      version: 2,
      status: "scheduled",
      effective_at: null,
    }),
  ]
  vi.mocked(api.catalog).mockResolvedValue(data)
  vi.mocked(api.history).mockResolvedValue([])
  await dashboard(api)
  fireEvent.click(screen.getByText("Scheduled · v2"))
  await screen.findByRole("dialog")
  fireEvent.click(screen.getByText("Done"))
  fireEvent.click(screen.getByLabelText("History: PS code"))
  await screen.findByText("No history recorded")
  expect(api.history).toHaveBeenLastCalledWith(
    "ps_code",
    0,
    expect.any(AbortSignal),
  )
})
test("closing and resuming authored drafts keeps only dirty values and removes clean editor state", async () => {
  await dashboard()
  fireEvent.click(screen.getByLabelText("Change Difference review"))
  change("Reason for change", "Retained draft")
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(screen.getByText("Resume draft")).toBeTruthy()
  fireEvent.click(screen.getByLabelText("Change Difference review"))
  expect(screen.getByLabelText("Reason for change")).toHaveProperty(
    "value",
    "Retained draft",
  )
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  fireEvent.click(screen.getByLabelText("Change PS code"))
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  fireEvent.click(screen.getByLabelText("Change PS code"))
  expect(screen.getByLabelText("Reason for change")).toHaveProperty("value", "")
})
test("authentication-derived policy administration and inaccessible storage fail closed independently", async () => {
  vi.mocked(useOptionalAuth).mockReturnValue({
    identity: {
      user: { id: "admin" },
      operations_team_id: null,
      capabilities: ["account_admin"],
    },
  } as ReturnType<typeof useOptionalAuth>)
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("disabled")
  })
  render(<PolicyDashboard services={services()} />)
  await screen.findByLabelText("Change Difference review")
  fireEvent.click(screen.getByLabelText("Change Difference review"))
  expect(screen.getByRole("alert").textContent).toContain(
    "storage is unavailable",
  )
})
test.each(["future", "past", "far"] as const)(
  "scheduled %s policy triggers a bounded catalog refresh timer",
  async (timing) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
    vi.setSystemTime(new Date("2026-11-14T00:00:00Z"))
    const api = services(),
      data = catalog()
    data.scheduled = [
      revision("review", {
        version: 2,
        status: "scheduled",
        effective_at:
          timing === "future"
            ? "2026-11-14T00:00:01Z"
            : timing === "past"
              ? "2026-11-13T00:00:00Z"
              : "2099-01-01T00:00:00Z",
      }),
    ]
    vi.mocked(api.catalog)
      .mockResolvedValueOnce(data)
      .mockResolvedValue(catalog())
    render(<PolicyDashboard services={api} admin />)
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    await act(async () =>
      vi.advanceTimersByTime(
        timing === "future" ? 1100 : timing === "past" ? 60_000 : 2_147_483_647,
      ),
    )
    expect(api.catalog).toHaveBeenCalledTimes(2)
  },
)
