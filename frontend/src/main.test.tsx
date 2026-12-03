// @vitest-environment jsdom
import type { ReactNode } from "react"
import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"

const root = vi.hoisted(() => ({ render: vi.fn(), create: vi.fn() }))
vi.mock("react-dom/client", () => ({
  default: { createRoot: root.create },
  createRoot: root.create,
}))
vi.mock("./CaseRouteApp.tsx", () => ({
  default: () => <p>Authenticated case router</p>,
}))
vi.mock("./PrototypeApp.tsx", () => ({
  default: () => <p>Design workspace</p>,
}))
vi.mock("./auth/AuthContext.tsx", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => (
    <section aria-label="Authentication boundary">{children}</section>
  ),
}))
vi.mock("./phase2/LivePhase2Provider.tsx", () => ({
  default: ({ children }: { children: ReactNode }) => (
    <section aria-label="Live service boundary">{children}</section>
  ),
}))
vi.mock("./phase2/Phase2Preview.tsx", () => ({
  default: () => <p>Synthetic phase 2 preview</p>,
}))
vi.mock("./reconciliation/ReconciliationReview.tsx", () => ({
  default: () => <p>Synthetic reconciliation review</p>,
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
test.each([
  [false, "0", "/", "Authenticated case router"],
  [false, "0", "/review/phase2", "Authenticated case router"],
  [true, "0", "/review/phase2", "Synthetic phase 2 preview"],
  [true, "1", "/review/reconciliation", "Synthetic reconciliation review"],
  [false, "1", "/", "Design workspace"],
  [true, "1", "/", "Design workspace"],
] as const)(
  "bootstrap DEV=%s design=%s path=%s selects the intended entry point",
  async (dev, design, path, expected) => {
    vi.stubEnv("DEV", dev)
    vi.stubEnv("VITE_DESIGN_REVIEW", design)
    window.history.replaceState(null, "", path)
    await import("./main.tsx")
    expect(root.create).toHaveBeenCalledWith(document.getElementById("root"))
    expect(root.render).toHaveBeenCalledOnce()
    const tree = root.render.mock.calls[0][0]
    root.create.mockImplementation(
      (
        await vi.importActual<typeof import("react-dom/client")>(
          "react-dom/client",
        )
      ).createRoot,
    )
    render(tree)
    await screen.findByText(expected)
    if (expected === "Authenticated case router") {
      expect(
        screen.getByRole("region", { name: "Authentication boundary" }),
      ).toBeTruthy()
      expect(
        screen.getByRole("region", { name: "Live service boundary" }),
      ).toBeTruthy()
    } else
      expect(
        screen.queryByRole("region", { name: "Authentication boundary" }),
      ).toBeNull()
  },
)
