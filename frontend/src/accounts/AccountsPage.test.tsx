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
import AccountsPage from "./AccountsPage.tsx"
import {
  listAccounts,
  setAccountStatus,
  type Account,
} from "../api/accounts.ts"
import { ApiError, NetworkError } from "../api/http.ts"
import { useAuth, useOptionalAuth } from "../auth/AuthContext.tsx"
import { selectFilter } from "../test/filterSelect.ts"
import { deferred } from "../test/fixtures.ts"

vi.mock("../api/accounts.ts", () => ({
  listAccounts: vi.fn(),
  setAccountStatus: vi.fn(),
}))
vi.mock("../auth/AuthContext.tsx", () => ({
  useOptionalAuth: vi.fn(),
  useAuth: vi.fn(),
}))
// Editor mechanics have their own real-editor tests; these scenarios exercise account commands.
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    disabled,
    error,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    disabled?: boolean
    error?: string
  }) => (
    <label>
      {label}
      <textarea
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {error && <span role="alert">{error}</span>}
    </label>
  ),
}))

const account = (id: string, values: Partial<Account> = {}): Account => ({
  id,
  username: id,
  display_name: `Person ${id}`,
  active: true,
  version: 3,
  operations_team_id: "team",
  capabilities: ["operations"],
  ...values,
})
const admin = account("admin", { capabilities: ["account_admin"] })
const target = account("target")
const apiError = (
  status: number,
  code: string,
  fields = {},
  requestId?: string,
) => new ApiError(status, code, "Synthetic error", fields, requestId, {})
const directory = () =>
  screen.getByRole("region", { name: "Account directory" })
const rowNames = () =>
  within(directory())
    .getAllByRole("button", { name: /^View account details/ })
    .map((button) => button.textContent)
let ended = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  ended = vi.fn()
  const auth = {
    identity: { user: { id: "self" }, capabilities: ["operations"] },
    sessionEnded: ended,
    refreshAccess: vi.fn(),
  } as unknown as NonNullable<ReturnType<typeof useOptionalAuth>>
  vi.mocked(useOptionalAuth).mockReturnValue(auth)
  vi.mocked(useAuth).mockReturnValue(auth)
  vi.mocked(listAccounts).mockResolvedValue([admin, target])
})
afterEach(cleanup)

async function openChange(name = "Person target", reenable = false) {
  await userEvent.click(
    await screen.findByRole("button", {
      name: `${reenable ? "Re-enable" : "Deactivate"} ${name}`,
    }),
  )
  return screen.getByRole("dialog", {
    name: reenable ? "Re-enable account" : "Deactivate account",
  })
}
async function confirmReason(reason = "  Reviewed access request  ") {
  fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
    target: { value: reason },
  })
  await userEvent.click(
    screen.getByRole("button", {
      name: /^(Confirm deactivation|Confirm re-enable)$/,
    }),
  )
}

test("loading, failed initial read, retry and an empty directory remain explicit", async () => {
  let reject: (error: Error) => void
  const pending = new Promise<Account[]>((_, fail) => {
    reject = fail
  })
  vi.mocked(listAccounts).mockReturnValueOnce(pending).mockResolvedValueOnce([])
  render(<AccountsPage />)
  expect(screen.getByText("Loading accounts")).toBeTruthy()
  await act(async () => reject(new NetworkError()))
  expect(await screen.findByText("Directory unavailable")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Retry" }))
  expect(await screen.findByText("No accounts yet")).toBeTruthy()
  expect(
    screen.getByText("0 accounts", { selector: "footer span" }),
  ).toBeTruthy()
})

test("a later refresh failure retains the directory and locks status changes until recovery", async () => {
  vi.mocked(listAccounts)
    .mockResolvedValueOnce([admin, target])
    .mockRejectedValueOnce(new NetworkError())
    .mockResolvedValue([admin, target])
  render(<AccountsPage />)
  const change = await screen.findByRole("button", {
    name: "Deactivate Person target",
  })
  await userEvent.click(
    screen.getByRole("button", { name: "Refresh accounts" }),
  )
  await screen.findByText(
    "Showing the last loaded directory. Refresh before changing account status.",
  )
  expect(change.matches(":disabled")).toBe(true)
  await userEvent.click(screen.getByRole("button", { name: "Retry" }))
  await waitFor(() => expect(change.matches(":disabled")).toBe(false))
})

test("directory reads all API pages before applying last-administrator protection and UI pagination", async () => {
  const records = Array.from({ length: 200 }, (_, index) =>
    account(`p-${String(index).padStart(3, "0")}`),
  )
  records[0] = admin
  vi.mocked(listAccounts)
    .mockResolvedValueOnce(records)
    .mockResolvedValueOnce([
      account("second-admin", { capabilities: ["account_admin"] }),
    ])
  render(<AccountsPage />)
  await screen.findByText("201 accounts")
  expect(listAccounts).toHaveBeenNthCalledWith(
    1,
    200,
    0,
    expect.any(AbortSignal),
  )
  expect(listAccounts).toHaveBeenNthCalledWith(
    2,
    200,
    200,
    expect.any(AbortSignal),
  )
  expect(
    screen
      .getByRole("button", { name: "Deactivate Person admin" })
      .matches(":disabled"),
  ).toBe(false)
  expect(rowNames()).toHaveLength(25)
  await userEvent.click(screen.getByRole("button", { name: "Next" }))
  expect(screen.getByText("26–50 of 201")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Previous" }))
  expect(screen.getByText("1–25 of 201")).toBeTruthy()
})

test("search, status/access filters, metrics and sorting select the requested people", async () => {
  vi.mocked(listAccounts).mockResolvedValue([
    admin,
    account("zeta", { display_name: "Alpha", active: false }),
    account("alpha", { display_name: "Zulu", capabilities: [] }),
    account("custom", { capabilities: ["external_reviewer"] }),
  ])
  render(<AccountsPage />)
  await screen.findByText("4 accounts")
  await selectFilter("Account sort order", "Name A–Z")
  expect(rowNames()[0]).toBe("Alpha")
  await selectFilter("Account sort order", "Active first")
  expect(rowNames().at(-1)).toBe("Alpha")
  await selectFilter("Assigned access filter", "No access granted")
  expect(rowNames()).toEqual(["Zulu"])
  await userEvent.click(screen.getByRole("button", { name: "Clear filters" }))
  await selectFilter("Account status filter", "Inactive")
  expect(rowNames()).toEqual(["Alpha"])
  await userEvent.click(
    within(screen.getByRole("region", { name: "Account totals" })).getByRole(
      "button",
      { name: /^Active administrators/ },
    ),
  )
  expect(rowNames()).toEqual(["Person admin"])
  await userEvent.click(
    within(screen.getByRole("region", { name: "Account totals" })).getByRole(
      "button",
      { name: /^All accounts/ },
    ),
  )
  fireEvent.change(screen.getByRole("searchbox", { name: "Search accounts" }), {
    target: { value: "external reviewer" },
  })
  expect(rowNames()).toEqual(["Person custom"])
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "not present" },
  })
  expect(screen.getByText("No accounts match")).toBeTruthy()
  await userEvent.click(
    screen.getAllByRole("button", { name: "Clear filters" }).at(-1)!,
  )
  expect(rowNames()).toHaveLength(4)
})

test("last administrator is protected in both the row and account details", async () => {
  render(<AccountsPage />)
  expect(
    (
      await screen.findByRole("button", { name: "Deactivate Person admin" })
    ).matches(":disabled"),
  ).toBe(true)
  await userEvent.click(
    screen.getByRole("button", { name: "Details for Person admin" }),
  )
  const details = screen.getByRole("dialog", { name: "Account details" })
  expect(
    within(details).getByText(
      "At least one active account administrator is required. This account cannot be deactivated.",
    ),
  ).toBeTruthy()
  expect(
    within(details)
      .getByRole("button", { name: "Deactivate account" })
      .matches(":disabled"),
  ).toBe(true)
  await userEvent.click(within(details).getByRole("button", { name: "Close" }))
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(setAccountStatus).not.toHaveBeenCalled()
})

test.each([false, true])(
  "confirmed status change records trimmed reason and the exact version (reenable=%s)",
  async (reenable) => {
    const chosen = { ...target, active: !reenable }
    vi.mocked(listAccounts).mockResolvedValue([admin, chosen])
    vi.mocked(setAccountStatus).mockResolvedValue({
      ...chosen,
      active: reenable,
      version: 4,
    })
    render(<AccountsPage />)
    await openChange("Person target", reenable)
    expect(
      screen
        .getByRole("button", {
          name: reenable ? "Confirm re-enable" : "Confirm deactivation",
        })
        .matches(":disabled"),
    ).toBe(true)
    await confirmReason()
    expect(setAccountStatus).toHaveBeenCalledExactlyOnceWith("target", {
      active: reenable,
      expected_version: 3,
      reason: "Reviewed access request",
    })
    await screen.findByText(
      `Person target ${reenable ? "re-enabled" : "deactivated"}`,
    )
    expect(screen.queryByRole("dialog")).toBeNull()
    await userEvent.click(
      screen.getByRole("button", { name: "Dismiss account update" }),
    )
    expect(
      screen.queryByText(
        `Person target ${reenable ? "re-enabled" : "deactivated"}`,
      ),
    ).toBeNull()
  },
)

test("self-deactivation ends the session after confirmation", async () => {
  const self = account("self")
  vi.mocked(listAccounts).mockResolvedValue([admin, self])
  vi.mocked(setAccountStatus).mockResolvedValue({
    ...self,
    active: false,
    version: 4,
  })
  render(<AccountsPage />)
  await openChange("Person self")
  expect(screen.getByText("You will be signed out")).toBeTruthy()
  await confirmReason()
  await waitFor(() => expect(ended).toHaveBeenCalledOnce())
})

test("submission validates missing and overlong reasons even if a form event bypasses the disabled button", async () => {
  render(<AccountsPage />)
  await openChange()
  fireEvent.submit(document.getElementById("account-status-change")!)
  await screen.findByText("Add a reason for this change.")
  fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
    target: { value: "x".repeat(2001) },
  })
  fireEvent.submit(document.getElementById("account-status-change")!)
  await screen.findByText(
    "Use 2,000 characters or fewer, including formatting.",
  )
  expect(setAccountStatus).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test.each([
  [new NetworkError(), "The result could not be confirmed", true],
  [apiError(409, "VERSION_CONFLICT"), "This account changed", true],
  [
    apiError(409, "ACCOUNT_STATE_UNCHANGED"),
    "Already in the requested state",
    true,
  ],
  [apiError(409, "LAST_ACTIVE_ADMIN"), "Keep one active administrator", true],
  [apiError(404, "NOT_FOUND"), "Account no longer available", true],
  [
    apiError(422, "VALIDATION_ERROR", { reason: "Explain the access change." }),
    "Check the reason",
    false,
  ],
  [apiError(422, "VALIDATION_ERROR"), "Check the reason", false],
  [apiError(403, "CSRF_FAILED"), "The request was not accepted", false],
  [apiError(403, "ORIGIN_DENIED"), "The request was not accepted", false],
  [
    apiError(503, "SERVICE_UNAVAILABLE"),
    "The result could not be confirmed",
    true,
  ],
  [apiError(500, "INTERNAL_ERROR"), "The result could not be confirmed", true],
  [
    apiError(400, "OTHER", {}, "request-7"),
    "The change could not be made",
    false,
  ],
  [apiError(400, "OTHER"), "The change could not be made", false],
  [new Error("unexpected response"), "The result could not be confirmed", true],
] as const)(
  "status error %s retains the reason and uses the required recovery (%s)",
  async (error, title, refresh) => {
    vi.mocked(setAccountStatus).mockRejectedValue(error)
    render(<AccountsPage />)
    await openChange()
    await confirmReason("Keep this explanation")
    await screen.findByText(title)
    await waitFor(() =>
      expect(listAccounts).toHaveBeenCalledTimes(refresh ? 2 : 1),
    )
    expect(
      (screen.getByRole("textbox", { name: "Reason" }) as HTMLTextAreaElement)
        .value,
    ).toBe("Keep this explanation")
    expect(setAccountStatus).toHaveBeenCalledOnce()
    if (error instanceof ApiError && error.requestId)
      expect(screen.getByText(/quote reference request-7/)).toBeTruthy()
  },
)

test.each([401, 403])(
  "authentication or authorization failure %s cannot leave editable account data",
  async (status) => {
    vi.mocked(setAccountStatus).mockRejectedValue(
      apiError(status, status === 403 ? "FORBIDDEN" : "UNAUTHENTICATED"),
    )
    render(<AccountsPage />)
    await openChange()
    await confirmReason()
    await waitFor(() => expect(setAccountStatus).toHaveBeenCalledOnce())
    if (status === 403) {
      await screen.findByRole("heading", { name: /access/i })
      expect(screen.queryByRole("dialog")).toBeNull()
      expect(screen.queryByRole("table")).toBeNull()
    } else expect(screen.queryByText("The change could not be made")).toBeNull()
  },
)

test("a conflicting refresh can show completion, deletion or newly protected administrator status", async () => {
  for (const state of ["completed", "deleted", "protected"] as const) {
    vi.mocked(listAccounts)
      .mockReset()
      .mockResolvedValueOnce([admin, target])
      .mockResolvedValue(
        state === "completed"
          ? [admin, { ...target, active: false }]
          : state === "deleted"
            ? [admin]
            : [{ ...target, capabilities: ["account_admin"] }],
      )
    vi.mocked(setAccountStatus).mockRejectedValue(
      apiError(409, "VERSION_CONFLICT"),
    )
    render(<AccountsPage />)
    await openChange()
    await confirmReason()
    const text =
      state === "completed"
        ? "The account is now in the requested state. No further change is needed."
        : state === "deleted"
          ? "This account is no longer in the directory. Close this window to continue."
          : "Last active administrator"
    await screen.findByText(text, { exact: true })
    const button = screen.queryByRole("button", {
      name: "Confirm deactivation",
    })
    expect(!button || button.matches(":disabled")).toBe(true)
    cleanup()
  }
})

test("busy requests cannot close or submit twice, and unmount discards a late response", async () => {
  const pending = deferred<Account>()
  vi.mocked(setAccountStatus).mockReturnValue(pending.promise)
  const mounted = render(<AccountsPage />)
  await openChange()
  await confirmReason()
  expect(
    screen.getByRole("button", { name: "Cancel" }).matches(":disabled"),
  ).toBe(true)
  fireEvent.submit(document.getElementById("account-status-change")!)
  expect(setAccountStatus).toHaveBeenCalledOnce()
  mounted.unmount()
  await act(async () => pending.resolve({ ...target, active: false }))
  expect(ended).not.toHaveBeenCalled()
})

test("unmount aborts a pending directory request and ignores its result", async () => {
  const pending = deferred<Account[]>()
  vi.mocked(listAccounts).mockReturnValue(pending.promise)
  const mounted = render(<AccountsPage />)
  const signal = vi.mocked(listAccounts).mock.calls[0][2]!
  mounted.unmount()
  expect(signal.aborted).toBe(true)
  await act(async () => pending.resolve([target]))
  expect(screen.queryByText("Person target")).toBeNull()
})

test.each([401, 403])(
  "initial directory access failure %s does not expose account controls",
  async (status) => {
    vi.mocked(listAccounts).mockRejectedValue(
      apiError(status, status === 403 ? "FORBIDDEN" : "UNAUTHENTICATED"),
    )
    render(<AccountsPage />)
    await waitFor(() => expect(listAccounts).toHaveBeenCalledOnce())
    if (status === 403) await screen.findByRole("heading", { name: /access/i })
    expect(screen.queryByRole("table")).toBeNull()
    expect(screen.queryByText("Directory unavailable")).toBeNull()
  },
)

test("a rejected directory read after unmount is ignored", async () => {
  const request = deferred<Account[]>()
  vi.mocked(listAccounts).mockReturnValue(request.promise)
  const view = render(<AccountsPage />)
  view.unmount()
  await act(async () => request.reject(new NetworkError()))
  expect(screen.queryByRole("alert")).toBeNull()
})

test("the account name opens details and details can initiate a status change without losing context", async () => {
  render(<AccountsPage />)
  await userEvent.click(
    await screen.findByRole("button", {
      name: "View account details for Person target",
    }),
  )
  await userEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Deactivate account",
    }),
  )
  expect(
    screen.getByRole("dialog", { name: "Deactivate account" }),
  ).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("an unverified status after conflict stays locked until its separate refresh succeeds", async () => {
  vi.mocked(listAccounts)
    .mockResolvedValueOnce([admin, target])
    .mockRejectedValueOnce(new NetworkError())
    .mockResolvedValue([admin, { ...target, version: 4 }])
  vi.mocked(setAccountStatus)
    .mockRejectedValueOnce(apiError(409, "VERSION_CONFLICT"))
    .mockResolvedValueOnce({ ...target, active: false, version: 5 })
  render(<AccountsPage />)
  await openChange()
  await confirmReason("Retain this reason")
  await screen.findByText(
    "Current status couldn’t be verified. Refresh before continuing.",
  )
  expect(
    screen
      .getByRole("button", { name: "Confirm deactivation" })
      .matches(":disabled"),
  ).toBe(true)
  await userEvent.click(screen.getByRole("button", { name: "Refresh status" }))
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Confirm deactivation" })
        .matches(":disabled"),
    ).toBe(false),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Confirm deactivation" }),
  )
  await screen.findByText("Person target deactivated")
  expect(setAccountStatus).toHaveBeenLastCalledWith("target", {
    active: false,
    expected_version: 4,
    reason: "Retain this reason",
  })
})

test("Escape cannot close a pending status write and a late rejection is discarded", async () => {
  const request = deferred<Account>()
  vi.mocked(setAccountStatus).mockReturnValue(request.promise)
  const view = render(<AccountsPage />)
  await openChange()
  await confirmReason()
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { bubbles: true, cancelable: true }),
  )
  expect(
    screen.getByRole("dialog", { name: "Deactivate account" }),
  ).toBeTruthy()
  view.unmount()
  await act(async () => request.reject(new NetworkError()))
  expect(screen.queryByRole("alert")).toBeNull()
})
