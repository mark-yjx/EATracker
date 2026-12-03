// @vitest-environment jsdom
import type { ReactNode } from "react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import CaseRouteApp from "./CaseRouteApp.tsx"
import { useAuth, useOptionalAuth } from "./auth/AuthContext.tsx"
import { CASE_ROUTE_EVENT } from "./cases/routes.ts"

vi.mock("./auth/AuthContext.tsx", () => ({
  useOptionalAuth: vi.fn(),
  useAuth: vi.fn(),
}))
vi.mock("./PrototypeApp.tsx", () => ({
  default: ({ workspaceIntro }: { workspaceIntro?: ReactNode }) => (
    <main>Workspace{workspaceIntro}</main>
  ),
  LiveFrame: ({
    children,
    section,
  }: {
    children: ReactNode
    section?: null
  }) => (
    <main data-section={section === null ? "none" : "cases"}>{children}</main>
  ),
}))
vi.mock("./cases/CaseDetailsPage.tsx", () => ({
  default: ({ id, userId }: { id: number; userId: string }) => (
    <p>
      Case {id}, operator {userId}
    </p>
  ),
}))
let auth: NonNullable<ReturnType<typeof useOptionalAuth>>
beforeEach(() => {
  vi.stubEnv("VITE_DESIGN_REVIEW", "0")
  window.history.replaceState(null, "", "/cases/42")
  auth = {
    status: "authenticated",
    identity: {
      user: {
        id: "operator",
        username: "synthetic",
        display_name: "Synthetic",
        active: true,
      },
      capabilities: ["operations"],
      operations_team_id: "team",
    },
    notice: null,
    serviceDown: false,
    accessNotice: "",
    refreshAccess: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    sessionEnded: vi.fn(),
    retryCheck: vi.fn(),
  }
  vi.mocked(useAuth).mockImplementation(() => auth)
  vi.mocked(useOptionalAuth).mockImplementation(() => auth)
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

test("authenticated operations users keep the requested case through query and browser navigation", () => {
  const view = render(<CaseRouteApp />)
  expect(screen.getByText("Case 42, operator operator")).toBeTruthy()
  act(() => {
    window.history.pushState(null, "", "/cases/77?tab=payment")
    window.dispatchEvent(new Event(CASE_ROUTE_EVENT))
  })
  expect(screen.getByText("Case 77, operator operator")).toBeTruthy()
  act(() => {
    window.history.replaceState(null, "", "/")
    window.dispatchEvent(new PopStateEvent("popstate"))
  })
  expect(screen.getByText("Workspace")).toBeTruthy()
  const remove = vi.spyOn(window, "removeEventListener")
  view.unmount()
  expect(remove).toHaveBeenCalledWith("popstate", expect.any(Function))
  expect(remove).toHaveBeenCalledWith(CASE_ROUTE_EVENT, expect.any(Function))
  remove.mockRestore()
})
test.each(["checking", "unauthenticated"] as const)(
  "%s sessions retain the deep link and show the sign-in workspace",
  (status) => {
    auth.status = status
    auth.identity = null
    render(<CaseRouteApp workspaceIntro={<span>Introduction</span>} />)
    expect(screen.getByText("Introduction")).toBeTruthy()
    expect(window.location.pathname).toBe("/cases/42")
  },
)
test("missing provider or missing identity cannot open a case", () => {
  vi.mocked(useOptionalAuth).mockReturnValue(null)
  const view = render(<CaseRouteApp />)
  expect(screen.getByText("Workspace")).toBeTruthy()
  vi.mocked(useAuth).mockImplementation(() => auth)
  vi.mocked(useOptionalAuth).mockImplementation(() => auth)
  auth.identity = null
  view.rerender(<CaseRouteApp />)
  expect(screen.getByText("Workspace")).toBeTruthy()
})
test("operations access is enforced for case routes but does not block other workspace areas", () => {
  auth.identity!.capabilities = []
  const view = render(<CaseRouteApp />)
  expect(
    screen.getByRole("heading", { name: "Operations Case access required" }),
  ).toBeTruthy()
  expect(screen.queryByText("Case 42, operator operator")).toBeNull()
  act(() => {
    window.history.replaceState(null, "", "/accounts")
    window.dispatchEvent(new PopStateEvent("popstate"))
  })
  expect(screen.getByText("Workspace")).toBeTruthy()
  view.unmount()
})
test("design review deliberately uses the demonstration workspace even for a case URL", () => {
  vi.stubEnv("VITE_DESIGN_REVIEW", "1")
  render(<CaseRouteApp />)
  expect(screen.getByText("Workspace")).toBeTruthy()
})
