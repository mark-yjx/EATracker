// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { ApiError, NetworkError } from "../api/http.ts"
import { deferred } from "../test/fixtures.ts"
import { useFinancialOperation } from "./useFinancialOperation.ts"
import type { OperationResult } from "./workflow.ts"

const key = "donut.operation.v1:team:payment"
const result = (
  id: string,
  state: OperationResult["state"] = "succeeded",
): OperationResult => ({ id, state, message: `Operation ${state}` })
const apiError = (status: number) =>
  new ApiError(status, "TEST", "Request refused", {}, undefined, {})
beforeEach(() => localStorage.clear())
afterEach(cleanup)
function setup(scope: string | null = "team:payment") {
  const operation = vi.fn(),
    settled = vi.fn(),
    succeeded = vi.fn()
  const view = renderHook(
    ({ scope }) =>
      useFinancialOperation(scope, { operation }, settled, succeeded),
    { initialProps: { scope } },
  )
  return { ...view, operation, settled, succeeded }
}

test.each(["pending", "unknown", "succeeded", "failed"] as const)(
  "an initial %s receipt retains or clears exactly its recovery ID",
  async (state) => {
    const hook = setup()
    const action = vi.fn(async (id: string) => result(id, state))
    await act(async () => hook.result.current.run(action, "save"))
    const id = action.mock.calls[0][0]
    expect(hook.result.current.message).toBe(`Operation ${state}`)
    if (state === "pending" || state === "unknown") {
      expect(localStorage.getItem(key)).toBe(id)
      expect(hook.result.current.blocked).toBe(true)
      expect(hook.settled).not.toHaveBeenCalled()
    } else {
      expect(localStorage.getItem(key)).toBeNull()
      expect(localStorage.getItem(`${key}:action`)).toBeNull()
      expect(hook.settled).toHaveBeenCalledOnce()
      expect(hook.succeeded).toHaveBeenCalledTimes(
        state === "succeeded" ? 1 : 0,
      )
    }
  },
)

test.each([400, 401, 403, 404, 409, 422])(
  "a definite initial rejection %s releases the recovery lock",
  async (status) => {
    const hook = setup()
    await act(async () =>
      hook.result.current.run(async () => {
        throw apiError(status)
      }, "confirm"),
    )
    expect(hook.result.current.error).toBe("Request refused")
    expect(hook.result.current.pending).toBe("")
    expect(hook.settled).toHaveBeenCalledOnce()
  },
)

test.each([new NetworkError(), apiError(500), "non-error rejection"])(
  "uncertain failure preserves identity: %s",
  async (error) => {
    const hook = setup()
    await act(async () =>
      hook.result.current.run(async () => {
        throw error
      }, "confirm"),
    )
    expect(hook.result.current.pending).not.toBe("")
    expect(hook.result.current.error).toBe(
      error instanceof Error
        ? error.message
        : "The operation result is unknown.",
    )
    expect(hook.settled).not.toHaveBeenCalled()
  },
)

test.each(["wrong-id", "invalid-state"])(
  "invalid %s receipts cannot unlock the operation",
  async (mode) => {
    const hook = setup()
    await act(async () =>
      hook.result.current.run(
        async (id) =>
          mode === "wrong-id"
            ? result("other")
            : {
                ...result(id),
                state: "corrupted",
              } as unknown as OperationResult,
        "save",
      ),
    )
    expect(hook.result.current.error).toMatch(
      mode === "wrong-id" ? /another operation/ : /not recognised/,
    )
    expect(hook.result.current.pending).toBeTruthy()
    expect(hook.settled).not.toHaveBeenCalled()
  },
)

test("scope is required and no pending operation makes recovery a no-op", async () => {
  const hook = setup(null),
    action = vi.fn()
  await act(async () => {
    await hook.result.current.run(action, "save")
    await hook.result.current.recover()
  })
  expect(hook.result.current.blocked).toBe(true)
  expect(hook.result.current.actionBlocked("save")).toBe(false)
  expect(action).not.toHaveBeenCalled()
  expect(hook.operation).not.toHaveBeenCalled()
})

test("unavailable storage blocks writes and recovery without inventing an ID", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("Blocked storage")
  })
  const hook = setup(),
    action = vi.fn()
  expect(hook.result.current.pending).toBe("storage-unavailable")
  await act(async () => {
    await hook.result.current.recover()
    await hook.result.current.run(action, "save")
  })
  expect(action).not.toHaveBeenCalled()
  expect(hook.operation).not.toHaveBeenCalled()
})

test("concurrent writes and recovery are blocked while the first request is in flight", async () => {
  const request = deferred<OperationResult>(),
    hook = setup()
  const action = vi.fn(() => request.promise),
    other = vi.fn()
  let running: Promise<void>
  act(() => {
    running = hook.result.current.run(action, "save")
  })
  await act(async () => {
    await hook.result.current.run(other, "save")
    await hook.result.current.recover()
  })
  expect(other).not.toHaveBeenCalled()
  expect(hook.operation).not.toHaveBeenCalled()
  expect(hook.result.current.busy).toBe(true)
  await act(async () => {
    request.resolve(result(hook.result.current.pending))
    await running
  })
  expect(hook.result.current.busy).toBe(false)
})

test("404 recovery permits only the original action with the same retained ID", async () => {
  const hook = setup()
  const action = vi
    .fn()
    .mockRejectedValueOnce(new NetworkError())
    .mockImplementation(async (id) => result(id))
  await act(async () => hook.result.current.run(action, "save"))
  const id = hook.result.current.pending
  hook.operation.mockRejectedValueOnce(apiError(404))
  await act(async () => hook.result.current.recover())
  expect(hook.result.current.actionBlocked("save")).toBe(false)
  expect(hook.result.current.actionBlocked("confirm")).toBe(true)
  const other = vi.fn()
  await act(async () => hook.result.current.run(other, "confirm"))
  expect(other).not.toHaveBeenCalled()
  await act(async () => hook.result.current.retry!())
  expect(action.mock.calls.map((call) => call[0])).toEqual([id, id])
  expect(hook.succeeded).toHaveBeenCalledExactlyOnceWith("save", result(id))
})

test.each([true, false])(
  "reopened operations recover their saved kind (kind=%s)",
  async (hasKind) => {
    localStorage.setItem(key, "retained")
    if (hasKind) localStorage.setItem(`${key}:action`, "confirm")
    const hook = setup()
    hook.operation.mockResolvedValue(result("retained"))
    await act(async () => hook.result.current.recover())
    expect(hook.succeeded).toHaveBeenCalledTimes(hasKind ? 1 : 0)
    expect(hook.settled).toHaveBeenCalledOnce()
  },
)

test.each([false, true])(
  "404 cannot authorize unknown actions and failed recovery remains locked (unknown error=%s)",
  async (unknown) => {
    localStorage.setItem(key, "retained")
    const hook = setup()
    hook.operation.mockRejectedValue(unknown ? null : apiError(404))
    await act(async () => hook.result.current.recover())
    expect(hook.result.current.blocked).toBe(true)
    expect(hook.result.current.retry).toBeUndefined()
    expect(hook.result.current.error).toBe(
      unknown ? "Could not recover the original operation." : "Request refused",
    )
  },
)

test("a retried rejection never discards the retained operation ID", async () => {
  localStorage.setItem(key, "retained")
  localStorage.setItem(`${key}:action`, "confirm")
  const hook = setup()
  hook.operation.mockRejectedValue(apiError(404))
  await act(async () => hook.result.current.recover())
  const action = vi.fn().mockRejectedValue(apiError(409))
  await act(async () => hook.result.current.run(action, "confirm"))
  expect(action).toHaveBeenCalledExactlyOnceWith("retained")
  expect(localStorage.getItem(key)).toBe("retained")
  expect(hook.settled).not.toHaveBeenCalled()
})

test("other views and changed access scope observe their own persisted operations", () => {
  const hook = setup()
  localStorage.setItem(key, "other-tab")
  act(() => window.dispatchEvent(new StorageEvent("storage", { key })))
  expect(hook.result.current.pending).toBe("other-tab")
  localStorage.setItem("donut.operation.v1:other-team", "other-scope")
  hook.rerender({ scope: "other-team" })
  expect(hook.result.current.pending).toBe("other-scope")
  localStorage.removeItem("donut.operation.v1:other-team")
  act(() => window.dispatchEvent(new CustomEvent("donut-financial-operation")))
  expect(hook.result.current.pending).toBe("")
})

test.each(["run-success", "run-failure", "recover-success", "recover-failure"])(
  "unmounted %s cannot clear persistence or notify its old view",
  async (mode) => {
    const request = deferred<OperationResult>()
    if (mode.startsWith("recover")) localStorage.setItem(key, "retained")
    const hook = setup()
    hook.operation.mockReturnValue(request.promise)
    let running: Promise<void>
    act(() => {
      running = mode.startsWith("run")
        ? hook.result.current.run(() => request.promise, "save")
        : hook.result.current.recover()
    })
    const id = hook.result.current.pending
    hook.unmount()
    await act(async () => {
      if (mode.endsWith("success")) request.resolve(result(id))
      else request.reject(new NetworkError())
      await running
    })
    expect(localStorage.getItem(key)).toBe(id)
    expect(hook.settled).not.toHaveBeenCalled()
    expect(hook.succeeded).not.toHaveBeenCalled()
  },
)
