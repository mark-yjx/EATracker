// @vitest-environment jsdom
import { useState } from "react"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import LivePhase2Provider from "./LivePhase2Provider.tsx"
import { usePhase2Services } from "./Phase2Provider.tsx"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import type { Identity } from "../api/auth.ts"

vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
let identity: Identity | null
let services: ReturnType<typeof usePhase2Services>
function Child() {
  services = usePhase2Services()
  const [value, setValue] = useState("")
  return (
    <label>
      Scoped draft
      <input value={value} onChange={(event) => setValue(event.target.value)} />
    </label>
  )
}
beforeEach(() => {
  identity = {
    user: {
      id: "operator",
      username: "ops",
      display_name: "Operator",
      active: true,
    },
    operations_team_id: "team",
    capabilities: ["operations"],
  }
  vi.mocked(useOptionalAuth).mockImplementation(
    () => ({ identity }) as ReturnType<typeof useOptionalAuth>,
  )
})
afterEach(cleanup)
test("identity activity refresh retains draft and service instance until access scope changes", () => {
  const view = render(
    <LivePhase2Provider>
      <Child />
    </LivePhase2Provider>,
  )
  const first = services
  expect(first).toBeTruthy()
  fireEvent.change(screen.getByLabelText("Scoped draft"), {
    target: { value: "Retained work" },
  })
  identity = {
    ...identity!,
    user: { ...identity!.user, display_name: "Refreshed name" },
  }
  view.rerender(
    <LivePhase2Provider>
      <Child />
    </LivePhase2Provider>,
  )
  expect(services).toBe(first)
  expect(screen.getByLabelText("Scoped draft")).toHaveProperty(
    "value",
    "Retained work",
  )
  identity = { ...identity!, operations_team_id: "new-team" }
  view.rerender(
    <LivePhase2Provider>
      <Child />
    </LivePhase2Provider>,
  )
  expect(services).not.toBe(first)
  expect(screen.getByLabelText("Scoped draft")).toHaveProperty("value", "")
})
test("capability changes and sign-out remount forms and remove authenticated service access", () => {
  const view = render(
    <LivePhase2Provider>
      <Child />
    </LivePhase2Provider>,
  )
  fireEvent.change(screen.getByLabelText("Scoped draft"), {
    target: { value: "Private draft" },
  })
  identity = { ...identity!, capabilities: ["operations", "case_supervisor"] }
  view.rerender(
    <LivePhase2Provider>
      <Child />
    </LivePhase2Provider>,
  )
  expect(screen.getByLabelText("Scoped draft")).toHaveProperty("value", "")
  identity = null
  view.rerender(
    <LivePhase2Provider>
      <Child />
    </LivePhase2Provider>,
  )
  expect(services).toBeNull()
})
test("provider may mount outside authenticated context without creating live services", () => {
  vi.mocked(useOptionalAuth).mockReturnValue(null)
  render(
    <LivePhase2Provider>
      <Child />
    </LivePhase2Provider>,
  )
  expect(services).toBeNull()
})
