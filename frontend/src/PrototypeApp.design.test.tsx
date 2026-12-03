// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest"

vi.hoisted(() => vi.stubEnv("VITE_DESIGN_REVIEW", "1"))
import "./test/richTextEnvironment.ts"
import PrototypeApp from "./PrototypeApp.tsx"

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/")
})
afterEach(cleanup)
afterAll(() => vi.unstubAllEnvs())

async function storyboard() {
  render(<PrototypeApp />)
  await userEvent.click(screen.getByTitle("Storyboard (design review)"))
  expect(
    screen.getByRole("heading", {
      name: "How a payment case moves through Operations",
    }),
  ).toBeTruthy()
}

test.each([
  ["M01 Sign in", "Sign in"],
  ["M02 Shared payment workspace", "Payment cases"],
  ["M03 Create payment case", "New payment case"],
  ["M04 Case detail & collaboration", "Above EA allowance review — Demo A"],
  ["M05 Calculation and its basis", "Above EA allowance review — Demo A"],
  ["M06 Online evidence & extraction", "Above EA allowance review — Demo A"],
  ["M07 Preview and confirm import", "Imports"],
  ["M08 Reconciliation & exceptions", "Reconciliation"],
  ["A01 Rule versions", "Rules"],
  ["A02 Account administration", "Accounts"],
  ["A03 Operations metrics", "Operations metrics"],
  ["A03b Management summary", "Management summary"],
])("storyboard opens %s as the advertised screen", async (frame, heading) => {
  await storyboard()
  await userEvent.click(screen.getByRole("button", { name: `Open ${frame}` }))
  expect(await screen.findByRole("heading", { name: heading })).toBeTruthy()
  expect(document.querySelector(".design-review-bar")?.textContent).toContain(
    frame.split(" ")[0],
  )
})

test.each([
  ["Failed sign-in", "Sign-in failed."],
  ["Expired · draft kept", "Your session ended"],
  ["Inactive account", "Account inactive"],
  ["Loading", "Loading payment cases"],
  ["Error · retry", "Cases couldn’t be loaded"],
  ["No match", "No matching cases"],
  ["Reminders", "In-app reminders"],
  ["Help & handover", "Project handover"],
  ["Field error", "New payment case"],
  ["Created once", "Payment case created"],
  ["Edit conflict", "Another colleague updated this case."],
  ["Transfer", "Transfer responsibility"],
  ["History", "Read-only history"],
  ["Comments", "Comments"],
  ["Missing input · Unknown", "Unknown"],
  ["Extraction failure", "Extraction failed"],
  ["Processing unavailable", "Processing unavailable."],
  ["Validation issue", "One row will be excluded."],
  ["Actual payments", "ACT-DEMO-91"],
  ["Result", "Expected import confirmed"],
  ["Ready to confirm", "No blocking exceptions"],
  ["Create version", "Create rule version"],
  ["Empty", "No aggregate data for this period"],
  ["Failure", "Summary unavailable"],
  ["Access denied", "Reporting access required"],
])("storyboard state %s exposes its intended feedback", async (state, text) => {
  await storyboard()
  const button = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".frame-states button"),
  ).find((item) => item.textContent?.startsWith(state))!
  expect(button).toBeTruthy()
  await userEvent.click(button)
  expect(document.querySelector(".review-state")?.textContent).toBe(
    `State · ${state}`,
  )
  expect(document.body.textContent).toContain(text)
})

test("review navigation moves in both directions and returns to the catalogue", async () => {
  await storyboard()
  await userEvent.click(
    screen.getByRole("button", { name: "Open M01 Sign in" }),
  )
  expect(
    screen.getByRole("button", { name: "‹ Previous" }).matches(":disabled"),
  ).toBe(true)
  await userEvent.click(screen.getByRole("button", { name: "Next ›" }))
  expect(document.querySelector(".design-review-bar")?.textContent).toContain(
    "M02",
  )
  await userEvent.click(screen.getByRole("button", { name: "‹ Previous" }))
  await userEvent.click(screen.getByRole("button", { name: "Storyboard" }))
  expect(screen.getAllByRole("button", { name: /^Open [AM]/ })).toHaveLength(12)
})

test("demo sign-in keeps password visibility explicit and returns inactive accounts to login", async () => {
  await storyboard()
  await userEvent.click(
    screen.getByRole("button", { name: /^Inactive account/ }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: "Return to sign in" }),
  )
  expect(
    screen.getByRole("button", { name: "Sign in" }).matches(":disabled"),
  ).toBe(true)
  fireEvent.change(screen.getByLabelText("Username"), {
    target: { value: "demo" },
  })
  fireEvent.change(screen.getByLabelText("Password"), {
    target: { value: "synthetic-only" },
  })
  await userEvent.click(screen.getByRole("button", { name: "Show password" }))
  expect(screen.getByLabelText("Password").getAttribute("type")).toBe("text")
  await userEvent.click(screen.getByRole("button", { name: "Hide password" }))
  expect(screen.getByLabelText("Password").getAttribute("type")).toBe(
    "password",
  )
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }))
  expect(document.querySelector(".design-review-bar")?.textContent).toContain(
    "M02",
  )
})

test("design-review account changes update the synthetic directory with protected last admin", async () => {
  await storyboard()
  await userEvent.click(
    screen.getByRole("button", { name: "Open A02 Account administration" }),
  )
  expect(
    (
      await screen.findByRole("button", { name: "Deactivate Alex Admin" })
    ).matches(":disabled"),
  ).toBe(true)
  await userEvent.click(
    screen.getByRole("button", { name: "Re-enable A. Patel" }),
  )
  const dialog = screen.getByRole("dialog", { name: "Re-enable account" })
  await userEvent.click(
    within(dialog).getByRole("button", {
      name: "Add Reason for access change",
    }),
  )
  const reason = screen.getByRole("textbox", { name: "Reason" })
  // The real rich-text editor receives an actual clipboard edit, as it does in the application.
  const user = userEvent.setup()
  await user.click(reason)
  await user.paste("Access reviewed for the demonstration")
  await user.click(screen.getByRole("button", { name: "Done" }))
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm re-enable" }),
  )
  expect(
    await screen.findByRole("button", { name: "Deactivate A. Patel" }),
  ).toBeTruthy()
  expect(screen.getByText("A. Patel re-enabled")).toBeTruthy()
})

async function openFrame(frame: string) {
  await storyboard()
  await userEvent.click(screen.getByRole("button", { name: `Open ${frame}` }))
}

test("workspace filters compose, clear and refresh without losing the chosen filter", async () => {
  render(<PrototypeApp />)
  await userEvent.click(screen.getByRole("button", { name: /Has blocker/ }))
  expect(screen.getByText("2 of 5 records")).toBeTruthy()
  fireEvent.change(
    screen.getByRole("textbox", { name: "Search payment cases" }),
    { target: { value: "not present" } },
  )
  expect(
    screen.getByRole("heading", { name: "No matching cases" }),
  ).toBeTruthy()
  await userEvent.click(
    screen.getAllByRole("button", { name: "Clear filters" })[0],
  )
  await userEvent.selectOptions(
    screen.getByLabelText("Lifecycle stage"),
    "Calculation review",
  )
  expect(screen.getByText("2 of 5 records")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Refresh" }))
  expect(
    screen.getByRole("heading", { name: "Loading payment cases" }),
  ).toBeTruthy()
  await waitFor(() =>
    expect(screen.queryByText("Loading payment cases")).toBeNull(),
  )
  expect(
    (screen.getByLabelText("Lifecycle stage") as HTMLSelectElement).value,
  ).toBe("Calculation review")
  await userEvent.click(screen.getByRole("button", { name: "PAY-DEMO-014" }))
  expect(screen.getByRole("heading", { name: "Case information" })).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Workspace" }))
  expect(screen.getByRole("heading", { name: "Payment cases" })).toBeTruthy()
})

test("case edits, transfer eligibility, comments and calculation versions have explicit transitions", async () => {
  await openFrame("M04 Case detail & collaboration")
  fireEvent.input(screen.getByLabelText("Description"), {
    target: { value: "Reviewed synthetic record" },
  })
  await userEvent.click(screen.getByRole("button", { name: "Save changes" }))
  expect(screen.getByText("Changes saved.")).toBeTruthy()
  await userEvent.click(
    screen.getByRole("button", { name: "Transfer responsibility" }),
  )
  const dialog = screen.getByRole("dialog", { name: "Transfer responsibility" })
  await userEvent.selectOptions(
    within(dialog).getByRole("combobox"),
    "A. Patel (inactive)",
  )
  fireEvent.change(within(dialog).getByLabelText(/Reason/), {
    target: { value: "Handover" },
  })
  expect(
    within(dialog)
      .getByRole("button", { name: "Transfer" })
      .matches(":disabled"),
  ).toBe(true)
  await userEvent.selectOptions(within(dialog).getByRole("combobox"), "Sam Lee")
  await userEvent.click(
    within(dialog).getByRole("button", { name: "Transfer" }),
  )
  expect(document.querySelector(".property-strip")?.textContent).toContain(
    "Sam Lee",
  )
  await userEvent.click(screen.getByRole("tab", { name: "Comments" }))
  fireEvent.change(screen.getByLabelText("Comment"), {
    target: { value: "Reviewed exact source." },
  })
  await userEvent.click(screen.getByRole("button", { name: "Add comment" }))
  expect(
    screen.getByText("Reviewed exact source.", { selector: ".comment p" }),
  ).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Withdraw" }))
  expect(screen.getByText("Comment withdrawn by author.")).toBeTruthy()
  await userEvent.click(screen.getByRole("tab", { name: "Calculation" }))
  for (const [label, value] of [
    ["Hours", "6"],
    ["Agreed rate", "50"],
    ["EA rate", "40"],
    ["Applicable date", "2026-11-13"],
  ]) {
    fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), {
      target: { value },
    })
  }
  expect(screen.getByText("Unsaved preview")).toBeTruthy()
  await userEvent.click(screen.getByRole("button", { name: "Recalculate" }))
  expect(screen.getByText("Result v3")).toBeTruthy()
  expect(document.querySelector(".timeline .current")?.textContent).toContain(
    "$300.00 agreed · $240.00 Base EA · $60.00 Above EA",
  )
  fireEvent.change(screen.getByLabelText(/^Hours/), { target: { value: "-1" } })
  expect(
    screen.getByRole("button", { name: "Recalculate" }).matches(":disabled"),
  ).toBe(true)
  await userEvent.click(
    screen.getByRole("button", { name: "Inputs and formula" }),
  )
  expect(screen.queryByLabelText(/^Hours/)).toBeNull()
})

test("evidence extraction recovery allows an explicit confirmation of selected suggestions", async () => {
  await storyboard()
  await userEvent.click(
    screen.getByRole("button", { name: "Extraction failure" }),
  )
  await userEvent.click(screen.getByRole("button", { name: "Retry" }))
  const confirm = screen.getByRole("button", {
    name: "Confirm selected suggestions",
  })
  await userEvent.click(confirm)
  expect(
    screen
      .getByRole("button", { name: "Selected suggestions confirmed" })
      .matches(":disabled"),
  ).toBe(true)
})

test.each(["Expected", "Actual"])(
  "%s demo import requires preview and explicit confirmation",
  async (mode) => {
    await openFrame("M07 Preview and confirm import")
    if (mode === "Actual")
      await userEvent.click(
        screen.getByRole("tab", { name: "Actual payments" }),
      )
    await userEvent.click(screen.getByRole("button", { name: "Continue" }))
    expect(screen.getByRole("heading", { name: "Preview rows" })).toBeTruthy()
    await userEvent.click(screen.getByRole("button", { name: "Back" }))
    expect(
      screen.getByRole("heading", {
        name: `${mode} — August 2025 demo sample.csv`,
      }),
    ).toBeTruthy()
    await userEvent.click(screen.getByRole("button", { name: "Continue" }))
    await userEvent.click(screen.getByRole("button", { name: "Continue" }))
    expect(
      screen.getByRole("heading", { name: "Resolve validation" }),
    ).toBeTruthy()
    await userEvent.click(
      screen.getByRole("button", {
        name: mode === "Expected" ? "Continue with 2 valid rows" : "Continue",
      }),
    )
    expect(screen.queryByText(`${mode} import confirmed`)).toBeNull()
    await userEvent.click(
      screen.getByRole("button", { name: "Confirm import" }),
    )
    expect(
      screen.getByRole("heading", { name: `${mode} import confirmed` }),
    ).toBeTruthy()
  },
)

test("demo reconciliation requires both evidence and a resolution before confirmation", async () => {
  await openFrame("M08 Reconciliation & exceptions")
  const confirm = screen.getByRole("button", { name: "Confirm reconciliation" })
  expect(confirm.matches(":disabled")).toBe(true)
  fireEvent.change(screen.getByLabelText(/^Resolution reason/), {
    target: { value: "Reviewed both exact instalments" },
  })
  expect(
    screen
      .getByRole("button", { name: "Record exception resolution" })
      .matches(":disabled"),
  ).toBe(true)
  fireEvent.change(screen.getByLabelText(/^Evidence reference/), {
    target: { value: "Synthetic retained evidence" },
  })
  await userEvent.click(
    screen.getByRole("button", { name: "Record exception resolution" }),
  )
  expect(screen.getByText("Exceptions resolved.")).toBeTruthy()
  await userEvent.click(confirm)
  expect(screen.getByText("Reconciled by Operations.")).toBeTruthy()
})

test("prototype controls switch personas, reporting periods and rule dialog dismissal", async () => {
  render(<PrototypeApp />)
  await userEvent.click(screen.getByTitle("Prototype controls"))
  await userEvent.click(
    screen.getByRole("button", { name: /Reporting-only manager/ }),
  )
  expect(
    screen.getByRole("heading", { name: "Management summary" }),
  ).toBeTruthy()
  await userEvent.click(screen.getByTitle("Prototype controls"))
  await userEvent.click(
    screen.getByRole("button", {
      name: /OperationsShared payment-case access/,
    }),
  )
  await userEvent.click(screen.getByTitle("Operations metrics"))
  await userEvent.selectOptions(screen.getByLabelText("Period"), "July 2025")
  expect(
    screen.getByRole("heading", { name: "No cases in this period" }),
  ).toBeTruthy()
  await userEvent.click(screen.getByTitle("Rules"))
  await userEvent.click(
    screen.getByRole("button", { name: "New rule version" }),
  )
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("dialog")).toBeNull()
  await userEvent.click(
    screen.getByRole("button", { name: "New rule version" }),
  )
  await userEvent.click(screen.getByRole("button", { name: "Create v4" }))
  expect(screen.queryByRole("dialog")).toBeNull()
})

test.each([
  ["Ready", "Payment cases"],
  ["Loading", "Loading payment cases"],
  ["Error", "Cases couldn’t be loaded"],
  ["Edit conflict — draft preserved", "Another colleague updated this case."],
  ["Extraction failure", "Extraction failed"],
  ["Extraction unavailable", "Processing unavailable."],
  ["Empty", "No aggregate data for this period"],
  ["Failure", "Summary unavailable"],
  ["Denied", "Reporting access required"],
  ["Normal login", "Sign in"],
  ["Failed login", "Sign-in failed."],
  ["Expired · draft kept", "Your session ended"],
  ["Inactive account", "Account inactive"],
])("prototype control %s opens a reviewable state", async (label, text) => {
  render(<PrototypeApp />)
  fireEvent.click(screen.getByTitle("Prototype controls"))
  fireEvent.click(screen.getByRole("button", { name: label }))
  expect(document.body.textContent).toContain(text)
})
test("prototype admin persona and storyboard shortcut close the controls", async () => {
  render(<PrototypeApp />)
  fireEvent.click(screen.getByTitle("Prototype controls"))
  fireEvent.click(
    screen.getByRole("button", { name: /Account administratorAccounts only/ }),
  )
  expect(screen.getByRole("heading", { name: "Accounts" })).toBeTruthy()
  fireEvent.click(screen.getByTitle("Prototype controls"))
  fireEvent.click(screen.getByRole("button", { name: "Open storyboard" }))
  expect(
    screen.getByRole("heading", {
      name: "How a payment case moves through Operations",
    }),
  ).toBeTruthy()
})
test("control close button, backdrop and internal clicks respect panel boundaries", () => {
  render(<PrototypeApp />)
  fireEvent.click(screen.getByTitle("Prototype controls"))
  fireEvent.mouseDown(document.querySelector(".panel.controls")!)
  expect(
    screen.getByRole("heading", { name: "Prototype controls" }),
  ).toBeTruthy()
  fireEvent.click(
    screen.getByRole("button", { name: "Close prototype controls" }),
  )
  fireEvent.click(screen.getByTitle("Prototype controls"))
  fireEvent.mouseDown(document.querySelector(".panel-layer")!)
  expect(
    screen.queryByRole("heading", { name: "Prototype controls" }),
  ).toBeNull()
})
test.each([0, 1, 2])(
  "reminder %s opens its Case only when a Case route is provided",
  (index) => {
    render(<PrototypeApp />)
    fireEvent.click(screen.getByRole("button", { name: "Reminders" }))
    fireEvent.mouseDown(document.querySelector(".panel.narrow")!)
    expect(screen.getByRole("heading", { name: "Reminders" })).toBeTruthy()
    fireEvent.click(document.querySelectorAll(".reminder")[index])
    expect(screen.queryByRole("heading", { name: "Reminders" })).toBeNull()
    if (index === 0)
      expect(
        screen.getByRole("heading", {
          name: "Above EA allowance review — Demo A",
        }),
      ).toBeTruthy()
    else
      expect(
        screen.getByRole("heading", { name: "Payment cases" }),
      ).toBeTruthy()
  },
)
test("reminder close and backdrop return to workspace; help is directly reachable", () => {
  render(<PrototypeApp />)
  fireEvent.click(screen.getByRole("button", { name: "Reminders" }))
  fireEvent.click(screen.getByRole("button", { name: "Close reminders" }))
  fireEvent.click(screen.getByRole("button", { name: "Reminders" }))
  fireEvent.mouseDown(document.querySelector(".panel-layer")!)
  expect(screen.queryByRole("heading", { name: "Reminders" })).toBeNull()
  fireEvent.click(screen.getAllByRole("button", { name: "Help" })[0])
  expect(screen.getByRole("heading", { name: "Project handover" })).toBeTruthy()
})
test.each(["Reload and compare", "Reconcile draft"])(
  "conflict %s keeps the Case available",
  async (action) => {
    await storyboard()
    fireEvent.click(screen.getByRole("button", { name: "Edit conflict" }))
    fireEvent.click(screen.getByRole("button", { name: action }))
    expect(
      screen.queryByText("Another colleague updated this case."),
    ).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Comment" }))
    expect(
      screen
        .getByRole("tab", { name: "Comments" })
        .getAttribute("aria-selected"),
    ).toBe("true")
    fireEvent.click(screen.getByRole("button", { name: "Calculation" }))
    expect(
      screen
        .getByRole("tab", { name: "Calculation" })
        .getAttribute("aria-selected"),
    ).toBe("true")
  },
)
test("design Case creation shows pending state and opens its created Case after completion", async () => {
  await openFrame("M03 Create payment case")
  fireEvent.change(screen.getByRole("textbox", { name: /^Subject/ }), {
    target: { value: "Synthetic design case" },
  })
  fireEvent.change(screen.getByRole("textbox", { name: /^Description/ }), {
    target: { value: "Synthetic explanation" },
  })
  const form = screen.getByRole("form", { name: "New payment case" })
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(screen.getByRole("button", { name: "Creating…" })).toBeTruthy()
  await screen.findByRole("heading", { name: "Payment case created" })
  fireEvent.click(screen.getByRole("button", { name: "Open case" }))
  expect(
    screen.getByRole("heading", { name: "Synthetic design case" }),
  ).toBeTruthy()
})
test("design workspace stage tiles can be selected and cleared", () => {
  render(<PrototypeApp />)
  const tile = document.querySelector<HTMLButtonElement>(".tile")!
  fireEvent.click(tile)
  expect(tile.getAttribute("aria-pressed")).toBe("true")
  fireEvent.click(tile)
  expect(tile.getAttribute("aria-pressed")).toBe("false")
})

test("the design workspace new-case action opens its form from the workspace", async () => {
  await storyboard()
  await userEvent.click(
    screen.getByRole("button", { name: "Open M02 Shared payment workspace" }),
  )
  await userEvent.click(
    screen.getByRole("button", { name: /New (payment )?case/ }),
  )
  expect(screen.getByRole("form", { name: "New payment case" })).toBeTruthy()
})

test('Escape cancels a design transfer without changing the owner', async () => {
  await openFrame('M04 Case detail & collaboration')
  const before = document.querySelector('.property-strip')?.textContent
  fireEvent.click(screen.getByRole('button', { name: 'Transfer responsibility' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.querySelector('.property-strip')?.textContent).toBe(before)
})
test('Escape closes an unsubmitted rule version', async () => {
  await openFrame('A01 Rule versions')
  fireEvent.click(screen.getByRole('button', { name: 'New rule version' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('v3 current')).toBeTruthy()
})
test('ordinary design workspace supports reminders, cancellation and creation', async () => {
  render(<PrototypeApp />)
  fireEvent.click(screen.getByRole('button', { name: 'Reminders 3' }))
  expect(screen.getByRole('heading', { name: 'Reminders' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Close reminders' }))
  fireEvent.click(screen.getByRole('button', { name: /New (payment )?case/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByRole('form', { name: 'New payment case' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /New (payment )?case/ }))
  fireEvent.change(screen.getByRole('textbox', { name: /^Subject/ }), { target: { value: 'Workspace-created synthetic case' } })
  fireEvent.change(screen.getByRole('textbox', { name: /^Description/ }), { target: { value: 'Synthetic evidence' } })
  fireEvent.submit(screen.getByRole('form', { name: 'New payment case' }))
  await screen.findByRole('heading', { name: 'Payment case created' })
  fireEvent.click(screen.getByRole('button', { name: 'Open case' }))
  expect(screen.getByRole('heading', { name: 'Workspace-created synthetic case' })).toBeTruthy()
})
