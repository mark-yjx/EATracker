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
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest"
vi.hoisted(() => {
  vi.stubEnv("VITE_DESIGN_REVIEW", "0")
  vi.stubEnv("VITE_CLIENT_DEMO", "1")
})
import PrototypeApp, { LiveFrame } from "./PrototypeApp.tsx"
import {
  useAuth,
  useOptionalAuth,
  useMe,
  type SignInFailure,
} from "./auth/AuthContext.tsx"
import { loadDemoLogins, type DemoLogin } from "./auth/demoLogin.ts"
import { createCase } from "./api/cases.ts"
import { ApiError, NetworkError } from "./api/http.ts"
import { navigateToCase } from "./cases/routes.ts"
import { caseRecord, deferred } from "./test/fixtures.ts"
import { loadDraft, saveDraft } from "./drafts.ts"
import { saveResume, loadResume } from "./resume.ts"
import { emptyCaseForm } from "./validation.ts"

vi.mock("./auth/AuthContext.tsx", () => ({
  useAuth: vi.fn(),
  useOptionalAuth: vi.fn(),
  useMe: vi.fn(),
}))
vi.mock("./auth/demoLogin.ts", () => ({ loadDemoLogins: vi.fn() }))
vi.mock("./api/cases.ts", async (original) => ({
  ...(await original<typeof import("./api/cases.ts")>()),
  createCase: vi.fn(),
}))
vi.mock("./cases/routes.ts", async (original) => ({
  ...(await original<typeof import("./cases/routes.ts")>()),
  navigateToCase: vi.fn(),
}))
vi.mock("./cases/WorkspacePage.tsx", () => ({
  default: ({ onNew }: { onNew: () => void }) => (
    <section>
      <h1>Live workspace</h1>
      <button onClick={onNew}>New synthetic Case</button>
    </section>
  ),
}))
vi.mock("./accounts/AccountsPage.tsx", () => ({
  default: () => <h1>Live accounts</h1>,
}))
vi.mock("./cases/PayrollPage.tsx", () => ({
  default: () => <h1>Live payroll</h1>,
}))
vi.mock("./cases/InsightsPage.tsx", () => ({
  default: () => <h1>Live insights</h1>,
}))
vi.mock("./imports/ImportsPage.tsx", () => ({
  default: () => <h1>Live imports</h1>,
}))
vi.mock("./reconciliation/BatchReconciliation.tsx", () => ({
  default: () => <h1>Live reconciliation</h1>,
}))
vi.mock("./supervisor/EARuleManagementPage.tsx", () => ({
  default: () => <h1>Live EA rules</h1>,
}))
vi.mock("./policies/PolicyDashboard.tsx", () => ({
  default: () => <h1>Live policies</h1>,
}))
let auth: ReturnType<typeof useAuth>
const accounts: DemoLogin[] = [
  {
    label: "Synthetic Operations",
    username: "synthetic-ops",
    password: "synthetic-ops-only",
  },
  {
    label: "Synthetic Admin",
    username: "synthetic-admin",
    password: "synthetic-admin-only",
  },
]
beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  localStorage.clear()
  window.history.replaceState(null, "", "/")
  auth = {
    status: "authenticated",
    identity: {
      user: {
        id: "operator",
        username: "synthetic-ops",
        display_name: "Synthetic Operator",
        active: true,
      },
      operations_team_id: "team",
      capabilities: [
        "operations",
        "account_admin",
        "ea_rule_admin",
        "case_supervisor",
      ],
    },
    notice: null,
    serviceDown: false,
    accessNotice: "",
    refreshAccess: vi.fn().mockResolvedValue(undefined),
    signIn: vi.fn().mockResolvedValue(null),
    signOut: vi.fn().mockResolvedValue(true),
    sessionEnded: vi.fn(),
    retryCheck: vi.fn(),
  }
  vi.mocked(useAuth).mockImplementation(() => auth)
  vi.mocked(useOptionalAuth).mockImplementation(() => auth)
  vi.mocked(useMe).mockReturnValue("Synthetic Operator")
  vi.mocked(loadDemoLogins).mockResolvedValue([])
  vi.mocked(createCase).mockResolvedValue({
    record: caseRecord(),
    replayed: false,
  })
})
afterEach(cleanup)
afterAll(() => vi.unstubAllEnvs())
function anonymous() {
  auth.status = "unauthenticated"
  auth.identity = null
}
async function fillLogin() {
  fireEvent.change(screen.getByRole("textbox", { name: "Username" }), {
    target: { value: "  synthetic-user  " },
  })
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "synthetic-secret" },
  })
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }))
}
async function newCase() {
  render(<PrototypeApp />)
  await userEvent.click(
    screen.getByRole("button", { name: "New synthetic Case" }),
  )
}
function fillCase() {
  fireEvent.change(screen.getByRole("textbox", { name: /^Subject/ }), {
    target: { value: "Synthetic case" },
  })
  fireEvent.change(screen.getByRole("textbox", { name: /^Description/ }), {
    target: { value: "Synthetic evidence review" },
  })
}
const submitCase = () =>
  fireEvent.submit(screen.getByRole("form", { name: "New payment case" }))
const error = (status: number, code: string, requestId?: string) =>
  new ApiError(
    status,
    code,
    "Synthetic error",
    { subject: "Subject rejected by server" },
    requestId,
    {},
  )

test("session check remains visibly pending without offering a sign-in submission", () => {
  anonymous()
  auth.status = "checking"
  render(<PrototypeApp />)
  expect(screen.getByText("Checking your session")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull()
})

test.each([
  ["invalid", "Sign-in failed."],
  ["unavailable", "The service is unavailable."],
  ["blocked", "Sign-in is blocked."],
  ["other", "Sign-in could not be completed."],
] as const)(
  "sign-in %s clears the rejected password and gives an actionable explanation",
  async (failure, title) => {
    anonymous()
    vi.mocked(auth.signIn).mockResolvedValueOnce(failure)
    render(<PrototypeApp />)
    expect(
      screen.getByRole("button", { name: "Sign in" }).matches(":disabled"),
    ).toBe(true)
    await fillLogin()
    expect(auth.signIn).toHaveBeenCalledWith(
      "synthetic-user",
      "synthetic-secret",
    )
    expect(await screen.findByText(title)).toBeTruthy()
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(
      "",
    )
    await fillLogin()
    await waitFor(() => expect(screen.queryByText(title)).toBeNull())
  },
)

test("service-check failure can be retried and session notices distinguish expiry from sign-out", async () => {
  anonymous()
  auth.serviceDown = true
  const view = render(<PrototypeApp />)
  fireEvent.click(screen.getByRole("button", { name: "Try again" }))
  expect(auth.retryCheck).toHaveBeenCalledOnce()
  auth.serviceDown = false
  auth.notice = "expired"
  view.rerender(<PrototypeApp />)
  expect(
    screen.getByRole("heading", { name: "Your session ended" }),
  ).toBeTruthy()
  auth.notice = "signed-out"
  view.rerender(<PrototypeApp />)
  expect(screen.getByText("You have signed out.")).toBeTruthy()
})

test("a pending sign-in cannot be submitted twice", async () => {
  anonymous()
  const pending = deferred<SignInFailure | null>()
  vi.mocked(auth.signIn).mockReturnValueOnce(pending.promise)
  render(<PrototypeApp />)
  await fillLogin()
  fireEvent.submit(
    screen.getByRole("button", { name: "Signing in…" }).closest("form")!,
  )
  expect(auth.signIn).toHaveBeenCalledOnce()
  await act(async () => pending.resolve(null))
  expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy()
})

test("published demo accounts can be selected, cleared and refilled after a failed password", async () => {
  anonymous()
  vi.mocked(loadDemoLogins).mockResolvedValue(accounts)
  vi.mocked(auth.signIn).mockResolvedValueOnce("invalid")
  render(<PrototypeApp />)
  await screen.findByLabelText("Demo account")
  expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe(
    accounts[0].username,
  )
  await userEvent.selectOptions(
    screen.getByLabelText("Demo account"),
    accounts[1].username,
  )
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(
    accounts[1].password,
  )
  fireEvent.click(screen.getByRole("button", { name: "Show password" }))
  expect(screen.getByLabelText("Password").getAttribute("type")).toBe("text")
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }))
  await screen.findByText("Sign-in failed.")
  await userEvent.click(
    screen.getByRole("button", { name: "Fill demo details again" }),
  )
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe(
    accounts[1].password,
  )
  await userEvent.selectOptions(screen.getByLabelText("Demo account"), "")
  expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("")
  expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("")
})

test.each([false, true])(
  "late demo-account reads respect typed input and unmount (%s)",
  async (unmount) => {
    anonymous()
    const pending = deferred<DemoLogin[]>()
    vi.mocked(loadDemoLogins).mockReturnValueOnce(pending.promise)
    const view = render(<PrototypeApp />)
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "already-typed" },
    })
    if (unmount) view.unmount()
    await act(async () => pending.resolve(accounts))
    if (!unmount)
      expect(
        (screen.getByLabelText("Username") as HTMLInputElement).value,
      ).toBe("already-typed")
    else expect(vi.mocked(loadDemoLogins).mock.calls[0][0].aborted).toBe(true)
  },
)

test.each([
  ["workspace", "Live workspace"],
  ["accounts", "Live accounts"],
  ["payroll", "Live payroll"],
  ["insights", "Live insights"],
  ["imports", "Live imports"],
  ["reconciliation", "Live reconciliation"],
  ["ea-rules", "Live EA rules"],
  ["settings", "Live policies"],
])(
  "authorised %s routes render their live page and preserve navigation state",
  (view, heading) => {
    window.history.replaceState(null, "", `/?view=${view}`)
    render(<PrototypeApp />)
    expect(screen.getByRole("heading", { name: heading })).toBeTruthy()
    expect(screen.getByText(/Demo: all data is fictional/)).toBeTruthy()
    expect(loadResume("operator")).toBeTruthy()
  },
)

test("resume is scoped to the same account and only allowed areas", () => {
  saveResume("operator", "Imports")
  render(<PrototypeApp />)
  expect(screen.getByRole("heading", { name: "Live imports" })).toBeTruthy()
})

test("unauthorised explicit route shows access information and an explicit access refresh", () => {
  auth.identity!.capabilities = ["operations"]
  window.history.replaceState(null, "", "/?view=accounts")
  render(<PrototypeApp />)
  expect(
    screen.getByRole("heading", { name: "Accounts access required" }),
  ).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: "Check my access" }))
  expect(auth.refreshAccess).toHaveBeenCalledOnce()
  expect(screen.queryByRole("heading", { name: "Live accounts" })).toBeNull()
})

test("accounts with no permissions keep sign out and an access explanation", async () => {
  auth.identity!.capabilities = []
  render(<PrototypeApp />)
  expect(
    screen.getByRole("heading", { name: "No application access assigned" }),
  ).toBeTruthy()
  expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull()
  await userEvent.click(screen.getAllByRole("button", { name: /^Account:/ })[0])
  expect(
    screen.getByText("No application access is currently assigned."),
  ).toBeTruthy()
})

test("account menu supports access refresh, escape, outside click, focus departure and sign-out retry", async () => {
  auth.accessNotice = "Access refreshed"
  vi.mocked(auth.signOut).mockResolvedValueOnce(false)
  render(
    <LiveFrame section="Workspace">
      <button>Content action</button>
    </LiveFrame>,
  )
  const trigger = screen.getAllByRole("button", { name: /^Account:/ })[0]
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole("menuitem", { name: "Check my access" }))
  expect(auth.refreshAccess).toHaveBeenCalledOnce()
  fireEvent.keyDown(document, { key: "Escape" })
  expect(screen.queryByRole("menu")).toBeNull()
  expect(document.activeElement).toBe(trigger)
  fireEvent.click(trigger)
  fireEvent.mouseDown(document.body)
  expect(screen.queryByRole("menu")).toBeNull()
  fireEvent.click(trigger)
  fireEvent.blur(trigger.parentElement!, {
    relatedTarget: screen.getByRole("button", { name: "Content action" }),
  })
  expect(screen.queryByRole("menu")).toBeNull()
  fireEvent.click(trigger)
  await userEvent.click(screen.getByRole("menuitem", { name: "Sign out" }))
  await screen.findByText(
    "Couldn’t sign out. Check your connection and try again.",
  )
  await userEvent.click(screen.getByRole("menuitem", { name: "Sign out" }))
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
})

test("visible sign out and the mobile More dialog preserve failed and busy outcomes", async () => {
  vi.mocked(auth.signOut).mockResolvedValueOnce(false)
  render(
    <LiveFrame>
      <p>Workspace content</p>
    </LiveFrame>,
  )
  await userEvent.click(screen.getByRole("button", { name: "Sign out" }))
  await screen.findByText("Couldn’t sign out. Try again.")
  const pending = deferred<boolean>()
  vi.mocked(auth.signOut).mockReturnValueOnce(pending.promise)
  const signout = screen.getByRole("button", { name: "Sign out" })
  fireEvent.click(signout)
  fireEvent.click(signout)
  expect(auth.signOut).toHaveBeenCalledTimes(2)
  await act(async () => pending.resolve(true))
  expect(screen.queryByRole("alert")).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "More" }))
  const dialog = screen.getByRole("dialog", { name: "More" })
  expect(
    within(dialog).getByRole("link", { name: "Accounts" }).getAttribute("href"),
  ).toBe("/?view=accounts")
  fireEvent(dialog, new Event("cancel", { bubbles: false, cancelable: true }))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("creating a Case validates locally, saves exact fields and opens the retained server identity", async () => {
  await newCase()
  submitCase()
  expect(createCase).not.toHaveBeenCalled()
  fillCase()
  await userEvent.click(
    screen.getByRole("button", { name: /Additional information/ }),
  )
  for (const [label, value] of [
    ["Engagement or SOW reference", "SOW-1"],
    ["Approved hours", "10.00"],
    ["Agreed rate", "100.00"],
    ["Work start date", "2026-10-01"],
    ["Work end date", "2026-10-15"],
    ["Pay cycle", "November"],
    ["PS code", "00123"],
    ["Chartfield", "CF-001"],
  ])
    fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), {
      target: { value },
    })
  submitCase()
  await screen.findByRole("heading", { name: "Payment case created" })
  expect(vi.mocked(createCase).mock.calls[0][0]).toMatchObject({
    subject: "Synthetic case",
    approved_hours: "10.00",
    ps_code: "00123",
    chartfield: "CF-001",
  })
  expect(loadDraft("operator")).toBeNull()
  await userEvent.click(screen.getByRole("button", { name: "Open case" }))
  expect(navigateToCase).toHaveBeenCalledWith(12)
})

test.each([
  [new NetworkError(), "The service could not be reached."],
  [error(500, "INTERNAL"), "The case may not have been saved."],
  [error(403, "FORBIDDEN"), "Your account cannot create cases."],
  [error(403, "CSRF_FAILED"), "The request was not accepted."],
  [error(403, "ORIGIN_DENIED"), "The request was not accepted."],
  [error(422, "OTHER", "trace-123"), "The case could not be created."],
  [error(400, "OTHER"), "The case could not be created."],
  [new Error("Other"), "The case could not be created."],
] as const)(
  "failed creation preserves the same submission for deliberate retries (%s)",
  async (cause, message) => {
    vi.mocked(createCase).mockRejectedValueOnce(cause)
    await newCase()
    fillCase()
    submitCase()
    await screen.findByText(message)
    const id = vi.mocked(createCase).mock.calls[0][1]
    expect(loadDraft("operator")?.submissionId).toBe(id)
    submitCase()
    await screen.findByRole("heading", { name: "Payment case created" })
    expect(vi.mocked(createCase).mock.calls[1][1]).toBe(id)
  },
)

test("a reused idempotency key requires an explicit new submission and a replay shows the original Case", async () => {
  vi.mocked(createCase)
    .mockRejectedValueOnce(error(409, "IDEMPOTENCY_KEY_REUSED"))
    .mockResolvedValueOnce({ record: caseRecord(), replayed: true })
  await newCase()
  fillCase()
  submitCase()
  await screen.findByText(
    "This submission was already used with different details.",
  )
  const old = vi.mocked(createCase).mock.calls[0][1]
  fireEvent.click(
    screen.getByRole("button", { name: "Start a new submission" }),
  )
  submitCase()
  await screen.findByText("Already saved.")
  expect(vi.mocked(createCase).mock.calls[1][1]).not.toBe(old)
  fireEvent.click(screen.getByRole("button", { name: "Back to workspace" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("server validation clears when the rejected field is edited and never discards other input", async () => {
  vi.mocked(createCase).mockRejectedValueOnce(error(422, "VALIDATION_ERROR"))
  await newCase()
  fillCase()
  submitCase()
  await screen.findByText("Check the highlighted fields.")
  fireEvent.change(screen.getByRole("textbox", { name: /^Subject/ }), {
    target: { value: "Corrected subject" },
  })
  expect(screen.queryByText("Check the highlighted fields.")).toBeNull()
  expect(
    (screen.getByRole("textbox", {
      name: /^Description/,
    }) as HTMLTextAreaElement).value,
  ).toBe("Synthetic evidence review")
})

test("closing preserves the same-account draft; explicit discard clears it", async () => {
  await newCase()
  fillCase()
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(loadDraft("operator")?.values.subject).toBe("Synthetic case")
  await userEvent.click(
    screen.getByRole("button", { name: "New synthetic Case" }),
  )
  expect(screen.getByText("Draft restored.")).toBeTruthy()
  fireEvent.click(screen.getAllByRole("button", { name: "Discard draft" })[0])
  expect(
    (screen.getByRole("textbox", { name: /^Subject/ }) as HTMLInputElement)
      .value,
  ).toBe("")
  expect(loadDraft("operator")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Discard draft" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("another user cannot inherit a retained creation draft and changing identity closes current panels", async () => {
  saveDraft({
    userId: "someone-else",
    values: {
      ...emptyCaseForm,
      subject: "Private draft",
      description: "Private detail",
    },
    submissionId: "old-key",
  })
  const view = render(<PrototypeApp />)
  fireEvent.click(screen.getByRole("button", { name: "New synthetic Case" }))
  expect(
    (screen.getByRole("textbox", { name: /^Subject/ }) as HTMLInputElement)
      .value,
  ).toBe("")
  auth.identity = {
    ...auth.identity!,
    user: { ...auth.identity!.user, id: "new-user" },
  }
  view.rerender(<PrototypeApp />)
  expect(screen.queryByRole("dialog")).toBeNull()
})

test("expired creation session retains draft without showing a false save error", async () => {
  vi.mocked(createCase).mockRejectedValueOnce(error(401, "UNAUTHENTICATED"))
  await newCase()
  fillCase()
  submitCase()
  await waitFor(() => expect(createCase).toHaveBeenCalledOnce())
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Create case" }).matches(":disabled"),
    ).toBe(false),
  )
  expect(loadDraft("operator")?.values.subject).toBe("Synthetic case")
  expect(screen.queryByText("The case could not be created.")).toBeNull()
})
test("Escape cannot close a pending Case write and closes it after the result arrives", async () => {
  const pending = deferred<Awaited<ReturnType<typeof createCase>>>()
  vi.mocked(createCase).mockReturnValue(pending.promise)
  await newCase()
  fillCase()
  submitCase()
  submitCase()
  expect(createCase).toHaveBeenCalledOnce()
  fireEvent.keyDown(document, { key: "Escape" })
  expect(screen.getByRole("dialog")).toBeTruthy()
  await act(async () =>
    pending.resolve({ record: caseRecord(), replayed: false }),
  )
  fireEvent.keyDown(document, { key: "Escape" })
  expect(screen.queryByRole("dialog")).toBeNull()
})
