// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import {
  AuthProvider,
  useAuth,
  useMe,
  useOptionalAuth,
} from "./AuthContext.tsx"
import { fetchIdentity, login, logout, type Identity } from "../api/auth.ts"
import {
  ApiError,
  NetworkError,
  setForbiddenHandler,
  setUnauthenticatedHandler,
} from "../api/http.ts"
import { deferred } from "../test/fixtures.ts"
vi.mock("../api/auth.ts", async (original) => ({
  ...(await original<typeof import("../api/auth.ts")>()),
  fetchIdentity: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
}))
vi.mock("../api/http.ts", async (original) => ({
  ...(await original<typeof import("../api/http.ts")>()),
  setForbiddenHandler: vi.fn(),
  setUnauthenticatedHandler: vi.fn(),
}))
let current: ReturnType<typeof useAuth>
const person = (changes: Partial<Identity> = {}): Identity => ({
  user: {
    id: "operator",
    username: "synthetic-ops",
    display_name: "Synthetic Operator",
    active: true,
  },
  capabilities: ["operations"],
  operations_team_id: "team",
  ...changes,
})
const err = (status: number, code = "ERROR") =>
  new ApiError(status, code, "Synthetic error", {}, undefined, {})
function Harness() {
  current = useAuth()
  return (
    <>
      <p>{current.status}</p>
      <p>{current.accessNotice}</p>
      <p>{current.notice}</p>
      <p>{useMe()}</p>
      <p>{String(current.serviceDown)}</p>
    </>
  )
}
function mount() {
  return render(
    <AuthProvider>
      <Harness />
    </AuthProvider>,
  )
}
beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/")
  vi.mocked(fetchIdentity).mockResolvedValue(person())
  vi.mocked(login).mockResolvedValue(person())
  vi.mocked(logout).mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

test.each([err(401), new NetworkError()])(
  "initial session check failure distinguishes unauthenticated from unavailable (%s)",
  async (error) => {
    vi.mocked(fetchIdentity).mockRejectedValueOnce(error)
    mount()
    expect(screen.getByText("checking")).toBeTruthy()
    await screen.findByText("unauthenticated")
    expect(current.serviceDown).toBe(
      !(error instanceof ApiError && error.status === 401),
    )
    act(() => current.retryCheck())
    await screen.findByText("authenticated")
    expect(current.serviceDown).toBe(false)
  },
)

test("late session checks cannot replace a newer successful login", async () => {
  const pending = deferred<Identity>()
  vi.mocked(fetchIdentity).mockReturnValueOnce(pending.promise)
  mount()
  await act(async () =>
    expect(await current.signIn("user", "synthetic")).toBeNull(),
  )
  await act(async () => pending.resolve(person({ capabilities: [] })))
  expect(current.identity?.capabilities).toEqual(["operations"])
})

test("superseded login resolves without replacing the current identity", async () => {
  mount()
  await screen.findByText("authenticated")
  const pending = deferred<Identity>()
  vi.mocked(login).mockReturnValueOnce(pending.promise)
  let outcome!: Promise<unknown>
  act(() => {
    outcome = current.signIn("old", "synthetic")
  })
  act(() => current.sessionEnded())
  await act(async () => pending.resolve(person()))
  expect(await outcome).toBe("other")
  expect(current.status).toBe("unauthenticated")
})

test.each([
  [err(401, "INVALID_CREDENTIALS"), "invalid"],
  [err(403, "CSRF_FAILED"), "other"],
  [err(403, "ORIGIN_DENIED"), "blocked"],
  [err(503), "unavailable"],
  [new NetworkError(), "unavailable"],
  [err(422), "other"],
  [new Error("unknown"), "other"],
] as const)(
  "sign-in maps error %s to its stable UI contract",
  async (error, expected) => {
    mount()
    await screen.findByText("authenticated")
    vi.mocked(login).mockRejectedValueOnce(error)
    await act(async () =>
      expect(await current.signIn("user", "synthetic")).toBe(expected),
    )
  },
)

test("failed logout retains identity, while already-revoked logout completes cleanly", async () => {
  mount()
  await screen.findByText("authenticated")
  vi.mocked(logout)
    .mockRejectedValueOnce(new NetworkError())
    .mockRejectedValueOnce(err(401))
  await act(async () => expect(await current.signOut()).toBe(false))
  expect(current.identity?.user.id).toBe("operator")
  window.history.replaceState(null, "", "/?view=imports")
  await act(async () => expect(await current.signOut()).toBe(true))
  expect(current.notice).toBe("signed-out")
  expect(window.location.search).toBe("")
})

test("access refresh is deduplicated and changed capabilities update the displayed identity", async () => {
  mount()
  await screen.findByText("authenticated")
  const pending = deferred<Identity>()
  vi.mocked(fetchIdentity).mockReturnValueOnce(pending.promise)
  let first: Promise<void>
  act(() => {
    first = current.refreshAccess()
    void current.refreshAccess()
  })
  expect(fetchIdentity).toHaveBeenCalledTimes(2)
  await act(async () => {
    pending.resolve(person({ capabilities: ["account_admin"] }))
    await first
  })
  expect(current.identity?.capabilities).toEqual(["account_admin"])
  expect(current.accessNotice).toContain("access has changed")
  vi.mocked(fetchIdentity).mockResolvedValue(
    person({ capabilities: ["account_admin"] }),
  )
  await act(async () => current.refreshAccess())
  expect(current.accessNotice).toBe("Your account access is up to date.")
})

test("failed access check is visible; automatic activity recovery clears it without a false explicit confirmation", async () => {
  mount()
  await screen.findByText("authenticated")
  vi.mocked(fetchIdentity).mockRejectedValueOnce(new NetworkError())
  await act(async () => current.refreshAccess())
  expect(current.accessNotice).toContain("could not be checked")
  const original = Date.now()
  vi.useFakeTimers()
  vi.setSystemTime(original + 600_000)
  await act(async () => fireEvent.pointerDown(window))
  expect(fetchIdentity).toHaveBeenLastCalledWith(true)
  expect(current.accessNotice).toBe("")
  const calls = vi.mocked(fetchIdentity).mock.calls.length
  fireEvent.keyDown(window, { key: "x" })
  expect(fetchIdentity).toHaveBeenCalledTimes(calls)
})

test("forbidden requests refresh permissions without replaying the denied operation", async () => {
  mount()
  await screen.findByText("authenticated")
  const handler = vi.mocked(setForbiddenHandler).mock.calls.at(-1)![0]!
  await act(async () => handler())
  expect(fetchIdentity).toHaveBeenLastCalledWith(false)
  expect(current.accessNotice).toContain(
    "action will not be retried automatically",
  )
  act(() => current.sessionEnded())
  const calls = vi.mocked(fetchIdentity).mock.calls.length
  await act(async () => handler())
  expect(fetchIdentity).toHaveBeenCalledTimes(calls)
})

test("unauthenticated handler expires only an established current session and is removed on unmount", async () => {
  const view = mount()
  await screen.findByText("authenticated")
  const handler = vi.mocked(setUnauthenticatedHandler).mock.calls.at(-1)![0]!
  act(() => handler())
  expect(current.notice).toBe("expired")
  expect(current.identity).toBeNull()
  act(() => handler())
  expect(current.notice).toBe("expired")
  view.unmount()
  expect(setUnauthenticatedHandler).toHaveBeenLastCalledWith(undefined)
  expect(setForbiddenHandler).toHaveBeenLastCalledWith(undefined)
})

test("a late access refresh cannot restore an identity after sign-out", async () => {
  mount()
  await screen.findByText("authenticated")
  const pending = deferred<Identity>()
  vi.mocked(fetchIdentity).mockReturnValueOnce(pending.promise)
  act(() => {
    void current.refreshAccess()
  })
  await act(async () => current.signOut())
  await act(async () => pending.resolve(person()))
  expect(current.status).toBe("unauthenticated")
  expect(current.identity).toBeNull()
  await act(async () => current.refreshAccess())
  expect(fetchIdentity).toHaveBeenCalledTimes(2)
})

test("current account changes reset navigation and replace prior display identity", async () => {
  mount()
  await screen.findByText("authenticated")
  window.history.replaceState(null, "", "/?view=imports")
  vi.mocked(fetchIdentity).mockResolvedValueOnce(
    person({
      user: {
        id: "another",
        username: "another",
        display_name: "Another operator",
        active: true,
      },
    }),
  )
  await act(async () => current.refreshAccess())
  expect(window.location.search).toBe("")
  expect(screen.getByText("Another operator")).toBeTruthy()
})

test("optional identity hooks are safe in the isolated design preview", () => {
  function Preview() {
    return (
      <p>
        {String(useOptionalAuth())}:{useMe()}
      </p>
    )
  }
  render(<Preview />)
  expect(screen.getByText(/^null:/)).toBeTruthy()
})

const timedPerson = (idle: number, absolute: number) => person({
  session_timing: { idle_remaining_seconds: idle, absolute_remaining_seconds: absolute },
})

async function mountTimed(idle: number, absolute: number) {
  vi.useFakeTimers()
  vi.mocked(fetchIdentity).mockResolvedValueOnce(timedPerson(idle, absolute))
  mount()
  await act(async () => {})
  await act(async () => { await vi.advanceTimersByTimeAsync(Math.max(0, Math.min(idle, absolute) - 60) * 1000) })
  return screen.getByRole('dialog', { name: 'Your session will end soon' })
}

test('an idle reader can extend time repeatedly and recover from a failed extension on the same page', async () => {
  const warning = await mountTimed(1800, 28800)
  window.history.replaceState(null, '', '/?view=imports')
  const stay = screen.getByRole('button', { name: 'Stay signed in' })
  const pending = deferred<Identity>()
  vi.mocked(fetchIdentity).mockReturnValueOnce(pending.promise)
  fireEvent.keyDown(stay, { key: 'Control' })
  expect(fetchIdentity).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.submit(stay.closest('form')!) })
  fireEvent.submit(stay.closest('form')!)
  expect(fetchIdentity).toHaveBeenCalledTimes(2)
  await act(async () => pending.reject(new NetworkError()))
  expect(screen.getByRole('alert').textContent).toContain('could not be extended')
  for (let renewal = 1; renewal <= 11; renewal++) {
    vi.mocked(fetchIdentity).mockResolvedValueOnce(timedPerson(1800, 28800 - 1740 * renewal))
    await act(async () => { fireEvent.click(stay) })
    expect(warning.hasAttribute('open')).toBe(false)
    expect(fetchIdentity).toHaveBeenLastCalledWith(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(1740000) })
    expect(warning.hasAttribute('open')).toBe(true)
  }
  fireEvent.click(screen.getByRole('button', { name: 'Close Your session will end soon' }))
  expect(warning.hasAttribute('open')).toBe(false)
  expect(window.location.search).toBe('?view=imports')
})

test('absolute expiry permits password-manager sign-in and preserves the page after a failed attempt', async () => {
  const warning = await mountTimed(1800, 45)
  window.history.replaceState(null, '', '/?view=payroll')
  const password = screen.getByLabelText('Password')
  expect(password.getAttribute('autocomplete')).toBe('current-password')
  fireEvent.change(password, { target: { value: 'synthetic-test' } })
  const submit = screen.getByRole('button', { name: 'Sign in and continue' })
  for (const failure of [new NetworkError(), err(401)]) {
    vi.mocked(login).mockRejectedValueOnce(failure)
    await act(async () => { fireEvent.click(submit) })
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(warning.hasAttribute('open')).toBe(true)
  }
  vi.mocked(login).mockResolvedValueOnce(timedPerson(1800, 28800))
  await act(async () => { fireEvent.click(submit) })
  expect(login).toHaveBeenLastCalledWith('synthetic-ops', 'synthetic-test')
  expect(warning.hasAttribute('open')).toBe(false)
  expect(window.location.search).toBe('?view=payroll')
})
