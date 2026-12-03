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
import EARuleManagementPage from "./EARuleManagementPage.tsx"
import * as api from "../api/supervisorRules.ts"
import { useOptionalAuth } from "../auth/AuthContext.tsx"
import { ApiError } from "../api/http.ts"

vi.mock("../api/supervisorRules.ts", () => ({
  createSupervisorRule: vi.fn(),
  getCheckpointStatus: vi.fn(),
  listRuleLifecycle: vi.fn(),
  listSupervisorRules: vi.fn(),
  publishSupervisorRule: vi.fn(),
  retireSupervisorRule: vi.fn(),
  supersedeSupervisorRule: vi.fn(),
  validateSupervisorRule: vi.fn(),
}))
vi.mock("../auth/AuthContext.tsx", () => ({ useOptionalAuth: vi.fn() }))
vi.mock("../ui/NoteField.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
  }) => (
    <textarea
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))
vi.mock("../cases/CommentEditor.tsx", () => ({
  default: ({
    label,
    value,
    onChange,
    disabled,
  }: {
    label: string
    value: string
    onChange: (value: string) => void
    disabled?: boolean
  }) => (
    <textarea
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}))

const rule = (
  values: Partial<api.SupervisorRule> = {},
): api.SupervisorRule => ({
  id: 1,
  version: "EA-2030",
  ea_rate: "61.2500",
  effective_from: "2030-01-01",
  effective_to: "2030-12-31",
  business_validation_status: "confirmed",
  source_reference: "Synthetic authority",
  formula_version: "above-ea-v1",
  rounding_version: "half-up-cents-v1",
  supersedes_rule_id: null,
  lifecycle_state: "validated",
  lifecycle_version: 2,
  created_at: "2026-11-13T00:00:00Z",
  ...values,
})
const checkpoint = (
  mode: api.CheckpointStatus["storage_mode"] = "moto",
): api.CheckpointStatus => ({
  storage_mode: mode,
  status: "pending",
  chain_id: "chain",
  entry_count: 5,
  pending_count: 2,
  anchored_count: 3,
  failed_count: 0,
  status_source: "database_outbox",
})
const draft: api.RuleDraft = {
  version: "EA-2031",
  ea_rate: "62.5000",
  effective_from: "2031-01-01",
  effective_to: "2031-12-31",
  business_validation_status: "confirmed",
  source_reference: "Synthetic new authority",
  reason: "Reviewed revision",
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(useOptionalAuth).mockReturnValue({
    identity: { user: { id: "maintainer" }, capabilities: ["ea_rule_admin"] },
  } as unknown as NonNullable<ReturnType<typeof useOptionalAuth>>)
  vi.mocked(api.listSupervisorRules).mockResolvedValue([rule()])
  vi.mocked(api.getCheckpointStatus).mockResolvedValue(checkpoint())
  vi.mocked(api.createSupervisorRule).mockResolvedValue(
    rule({ version: draft.version }),
  )
  vi.mocked(api.supersedeSupervisorRule).mockResolvedValue(
    rule({ version: draft.version }),
  )
  vi.mocked(api.validateSupervisorRule).mockResolvedValue(rule())
  vi.mocked(api.publishSupervisorRule).mockResolvedValue(
    rule({ lifecycle_state: "publish_pending" }),
  )
  vi.mocked(api.retireSupervisorRule).mockResolvedValue(
    rule({ lifecycle_state: "retired" }),
  )
  vi.mocked(api.listRuleLifecycle).mockResolvedValue([])
})
afterEach(cleanup)
async function mount() {
  const view = render(<EARuleManagementPage />)
  await screen.findByText("EA-2030", { selector: "td strong" })
  return view
}
async function fillDraft() {
  for (const [label, value] of [
    ["Version", draft.version],
    ["EA rate (per hour)", draft.ea_rate],
    ["Effective from", draft.effective_from],
    ["Effective to", draft.effective_to],
    ["Source reference", draft.source_reference],
    ["Reason for change", draft.reason],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  await userEvent.selectOptions(
    screen.getByLabelText(/^Business validation/),
    "confirmed",
  )
}
async function decision(action: string) {
  await userEvent.click(screen.getByRole("button", { name: action }))
  fireEvent.change(
    screen.getByRole("textbox", { name: "Rule decision reason" }),
    { target: { value: "  Checked source evidence  " } },
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Confirm decision" }),
  )
}

test("unauthorised accounts see the permission explanation", async () => {
  vi.mocked(useOptionalAuth).mockReturnValue(null)
  render(<EARuleManagementPage />)
  expect(screen.getByRole("alert").textContent).toBe(
    "You do not have permission to manage EA rules.",
  )
  expect(
    screen.queryByRole("button", { name: "Create draft revision" }),
  ).toBeNull()
  await waitFor(() => expect(api.getCheckpointStatus).toHaveBeenCalledOnce())
})

test.each([
  ["moto", "Local mock"],
  ["s3", "Configured object store"],
  ["disabled", "Not configured"],
] as const)(
  "checkpoint mode %s identifies the configured storage and exact counters",
  async (mode, label) => {
    vi.mocked(api.getCheckpointStatus).mockResolvedValue(checkpoint(mode))
    await mount()
    expect(
      screen.getByRole("region", { name: "Checkpoint status" }).textContent,
    ).toContain(`Audit checkpoint · ${label}`)
    expect(screen.getByText("2 pending · 3 anchored · 0 failed")).toBeTruthy()
  },
)

test("empty rule list and loading are explicit", async () => {
  let resolve: (rules: api.SupervisorRule[]) => void
  vi.mocked(api.listSupervisorRules).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  render(<EARuleManagementPage />)
  expect(screen.getByText("Loading rules…")).toBeTruthy()
  await act(async () => resolve([]))
  expect(screen.getByText("No rule revisions are recorded yet.")).toBeTruthy()
})

test("create revision submits all source fields, then resets the form after a successful refresh", async () => {
  await mount()
  await fillDraft()
  await userEvent.click(
    screen.getByRole("button", { name: "Create draft revision" }),
  )
  expect(api.createSupervisorRule).toHaveBeenCalledExactlyOnceWith(draft)
  expect(await screen.findByText("Created EA-2031.")).toBeTruthy()
  expect((screen.getByLabelText("Version") as HTMLInputElement).value).toBe("")
  expect(api.listSupervisorRules).toHaveBeenCalledTimes(2)
})

test("superseding copies only the period and validation state, and sends the original lifecycle version", async () => {
  await mount()
  await userEvent.click(screen.getByRole("button", { name: "Supersede" }))
  expect(
    (screen.getByLabelText("Effective from") as HTMLInputElement).value,
  ).toBe("2030-01-01")
  expect((screen.getByLabelText("Version") as HTMLInputElement).value).toBe("")
  await userEvent.click(
    screen.getByRole("button", { name: "Cancel supersede" }),
  )
  expect(
    screen.getByRole("heading", { name: "Create a rule revision" }),
  ).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Supersede" }))
  await fillDraft()
  await userEvent.click(
    screen.getByRole("button", { name: "Create superseding revision" }),
  )
  expect(api.supersedeSupervisorRule).toHaveBeenCalledExactlyOnceWith(1, {
    ...draft,
    expected_lifecycle_version: 2,
  })
  expect(
    await screen.findByText("Created EA-2031 as a new immutable revision."),
  ).toBeTruthy()
})

test.each([
  ["Validate", "validateSupervisorRule"],
  ["Publish", "publishSupervisorRule"],
  ["Retire", "retireSupervisorRule"],
] as const)(
  "%s requires a bounded reason and sends an explicit versioned decision",
  async (action, method) => {
    await mount()
    await userEvent.click(screen.getByRole("button", { name: action }))
    expect(
      screen
        .getByRole("button", { name: "Confirm decision" })
        .matches(":disabled"),
    ).toBe(true)
    fireEvent.change(
      screen.getByRole("textbox", { name: "Rule decision reason" }),
      { target: { value: "x".repeat(2001) } },
    )
    expect(
      screen
        .getByRole("button", { name: "Confirm decision" })
        .matches(":disabled"),
    ).toBe(true)
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await decision(action)
    expect(api[method]).toHaveBeenCalledExactlyOnceWith(1, {
      expected_lifecycle_version: 2,
      reason: "Checked source evidence",
    })
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(screen.getByRole("status").textContent).toContain(
      action === "Publish"
        ? "only after its checkpoint is verified"
        : `${action.toLowerCase()} action recorded`,
    )
  },
)

test("unconfirmed validated rules cannot publish and retired rules only expose their history", async () => {
  vi.mocked(api.listSupervisorRules).mockResolvedValue([
    rule({ business_validation_status: "pending", source_reference: null }),
    rule({
      id: 2,
      version: "EA-OLD",
      lifecycle_state: "retired",
      supersedes_rule_id: 3,
    }),
    rule({ id: 3, version: "EA-WAIT", lifecycle_state: "publish_pending" }),
    rule({ id: 4, version: "EA-LIVE", lifecycle_state: "published" }),
  ])
  await mount()
  expect(
    screen.getByRole("button", { name: "Publish" }).matches(":disabled"),
  ).toBe(true)
  expect(screen.getByText("Legacy provisioned rule")).toBeTruthy()
  const retired = screen
    .getByText("EA-OLD", { selector: "td strong" })
    .closest("tr")!
  expect(
    within(retired)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["History"])
})

test("history retains every transition and server validation evidence", async () => {
  vi.mocked(api.listRuleLifecycle).mockResolvedValue(
    (["created", "validated", "published", "retired"] as const).map(
      (action, index) => ({
        action,
        lifecycle_version: index + 1,
        actor_user_id: "maintainer",
        occurred_at: "2026-11-13T01:00:00Z",
        reason: `Recorded ${action}`,
        validation_evidence: action === "validated" ? { valid: true } : null,
      }),
    ),
  )
  await mount()
  await userEvent.click(screen.getByRole("button", { name: "History" }))
  await screen.findByRole("heading", { name: "History · EA-2030" })
  expect(screen.getByText('Server validation: {"valid":true}')).toBeTruthy()
  expect(screen.getByText("Recorded retired")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Close" }))
  expect(
    screen.queryByRole("heading", { name: "History · EA-2030" }),
  ).toBeNull()
})

test.each([true, false])(
  "load failures (API=%s) remain visible and Refresh retries",
  async (structured) => {
    vi.mocked(api.listSupervisorRules).mockRejectedValueOnce(
      structured
        ? new ApiError(
            503,
            "UNAVAILABLE",
            "Rule service unavailable",
            {},
            undefined,
            {},
          )
        : new Error("offline"),
    )
    render(<EARuleManagementPage />)
    expect((await screen.findByRole("alert")).textContent).toContain(
      structured
        ? "Rule service unavailable"
        : "Could not load EA rule information.",
    )
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }))
    expect(
      await screen.findByText("EA-2030", { selector: "td strong" }),
    ).toBeTruthy()
  },
)

test.each([
  "create",
  "supersede",
  "validate",
  "publish",
  "retire",
  "history",
] as const)(
  "%s failures retain the form or reason and do not report success",
  async (operation) => {
    const methods = {
      create: api.createSupervisorRule,
      supersede: api.supersedeSupervisorRule,
      validate: api.validateSupervisorRule,
      publish: api.publishSupervisorRule,
      retire: api.retireSupervisorRule,
      history: api.listRuleLifecycle,
    }
    vi.mocked(methods[operation]).mockRejectedValueOnce(new Error("offline"))
    await mount()
    if (operation === "create" || operation === "supersede") {
      if (operation === "supersede")
        await userEvent.click(screen.getByRole("button", { name: "Supersede" }))
      await fillDraft()
      await userEvent.click(
        screen.getByRole("button", {
          name:
            operation === "create"
              ? "Create draft revision"
              : "Create superseding revision",
        }),
      )
      await screen.findByText("Could not save the EA rule.")
      expect((screen.getByLabelText("Version") as HTMLInputElement).value).toBe(
        draft.version,
      )
    } else if (operation === "history") {
      await userEvent.click(screen.getByRole("button", { name: "History" }))
      await screen.findByText("Could not load rule history.")
    } else {
      await decision(operation[0].toUpperCase() + operation.slice(1))
      await waitFor(() =>
        expect(
          screen
            .getAllByRole("alert")
            .some((item) =>
              item.textContent?.includes(`Could not ${operation} the EA rule.`),
            ),
        ).toBe(true),
      )
      expect(
        (screen.getByRole("textbox", {
          name: "Rule decision reason",
        }) as HTMLTextAreaElement).value,
      ).toContain("Checked source evidence")
    }
    expect(
      screen.queryByText(
        /action recorded\.|Publication requested;|^Created EA-/,
      ),
    ).toBeNull()
  },
)

test("an aborted initial load is not shown as a service failure", async () => {
  vi.mocked(api.listSupervisorRules).mockRejectedValueOnce(
    new DOMException("Aborted", "AbortError"),
  )
  render(<EARuleManagementPage />)
  await screen.findByText("No rule revisions are recorded yet.")
  expect(screen.queryByRole("alert")).toBeNull()
})

test('native dialog cancellation leaves the rule decision unsent', async () => {
  await mount()
  fireEvent.click(screen.getByRole('button', { name: 'Retire' }))
  const dialog = screen.getByRole('dialog')
  fireEvent(dialog, new Event('cancel', { bubbles: false, cancelable: true }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(api.retireSupervisorRule).not.toHaveBeenCalled()
})
