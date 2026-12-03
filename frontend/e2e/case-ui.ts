import { expect, type Locator, type Page } from '@playwright/test'

const REFERENCE_LABELS = ['Reference', 'Pay cycle', 'PS code', 'Chartfield']

/** References sit in a collapsed "References & request context" group of the details form. */
async function showReferences(page: Page) {
  const references = page.locator('#case-details details.is-references')
  if (await references.count() && await references.getAttribute('open') === null) await references.locator('summary').click()
}

/**
 * The details editor. At the journey's details step it is already open; otherwise
 * "Saved details" → "Edit details" starts it (focusing Hours). References are expanded unless asked not to.
 */
export async function editCaseDetails(page: Page, { references = true } = {}) {
  const form = page.getByRole('form', { name: 'Edit case details', exact: true })
  if (!await form.isVisible()) {
    await openCasePanel(page, 'case-details')
    if (!await form.isVisible()) await page.getByRole('region', { name: 'Case details', exact: true }).getByRole('button', { name: 'Edit details', exact: true }).click()
  }
  await expect(form).toBeVisible()
  if (references) await showReferences(page)
  return form
}

/** Detail work dates use controlled Australian entry; API assertions stay ISO. */
export async function fillCaseDetailField(page: Page, label: string, value: string) {
  if (REFERENCE_LABELS.includes(label)) await showReferences(page)
  if (label === 'Start date' || label === 'End date') {
    const entered = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}` : value
    await page.getByLabel(`${label} (DD/MM/YYYY)`, { exact: true }).fill(entered)
  } else if (await page.locator(`[data-note-label=${JSON.stringify(label)}]`).count()) await fillNote(page, label, value)
  else await page.getByLabel(label, { exact: true }).fill(value)
}

export const emptyAttentionPage = {
  items: [], total: 0, matching_cases: 0, needs_attention: 0,
  counts: { blocked: 0, inactive_owner: 0, payroll_risk: 0, action_due: 0, payment_review: 0, finance_follow_up: 0, missing_information: 0 },
  unknown_payroll: 0, unknown_payment: 0, evaluated_on: '2026-10-22', limit: 20, offset: 0,
}

// Coordination tools open beside the current step from the status strip; rare and risky actions sit under More.
const SIDE_TOOLS: Record<string, string | RegExp> = { 'case-coordination': 'owner', 'case-blockers': /blockers?$/, 'case-comments': 'Comments', 'case-history': 'History' }
const MORE_ACTIONS: Record<string, string> = { 'case-details': 'Saved details', 'case-payment-review': 'Payment review', 'case-workflow': 'Record an outcome' }

/** Open a Case record or tool the way a person would: status strip, More menu, or (step records) its address. */
export async function openCasePanel(page: Page, id: string) {
  const strip = page.getByRole('navigation', { name: 'Case status and tools', exact: true })
  const side = SIDE_TOOLS[id], more = MORE_ACTIONS[id]
  if (side) {
    const trigger = side === 'owner' ? strip.locator('.journey-chip.is-owner') : strip.getByRole('button', { name: side, exact: typeof side === 'string' })
    if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click()
  }
  else if (more && await openMore(page, more)) { /* opened from More */ }
  // Calculation and payroll records belong to their stages; open them by address.
  else await page.evaluate(target => { history.replaceState(null, '', location.pathname + location.search); location.hash = target }, id)
  const panel = page.locator(`#${id}`)
  await expect(panel).toBeVisible()
  await expect(panel).toBeInViewport()
  return panel
}

async function openMore(page: Page, label: string) {
  const strip = page.getByRole('navigation', { name: 'Case status and tools', exact: true })
  await strip.getByRole('button', { name: 'More Case actions', exact: true }).click()
  const item = page.locator('#journey-more-menu').getByRole('button', { name: label, exact: true })
  if (await item.count()) { await item.click(); return true }
  await page.keyboard.press('Escape')
  return false
}

/**
 * Payment work in the guided journey: evidence opens from "Payment review"; allocation,
 * difference follow-up and completion are the current payment step's own buttons.
 */
export type PaymentTaskName = 'evidence' | 'allocate' | 'followup' | 'complete'
export async function openPaymentTask(page: Page, task: PaymentTaskName) {
  if (task === 'evidence') return openCasePanel(page, 'case-payment-review')
  const current = page.getByRole('region', { name: 'Current guided step', exact: true })
  // The step buttons show on a current payment step and on the opened Payment review record.
  if (!await current.getByRole('group', { name: 'Payment steps', exact: true }).isVisible()) await openCasePanel(page, 'case-payment-review')
  const steps = current.getByRole('group', { name: 'Payment steps', exact: true })
  const label = task === 'allocate' ? 'Check payment' : task === 'followup' ? 'Resolve difference' : /^(Record payment|Reconcile|Reopen)$/
  await steps.getByRole('button', { name: label, exact: typeof label === 'string' }).click()
  const panel = page.locator(`.payment-task-panel[data-task="${task}"]`)
  await expect(panel).toBeVisible()
  return panel
}

export async function openWorkspaceFilters(page: Page) {
  const search = page.getByRole('searchbox', { name: 'Search cases', exact: true })
  await expect(search).toBeVisible()
  return search
}

/**
 * Reconciliation cannot be completed. The guided completion form omits "Mark as reconciled"
 * until payment is recorded, and disables it when checks fail; either way it is not usable.
 */
export async function expectReconcileBlocked(completion: Locator) {
  await expect(completion.getByRole('button', { name: /^(Record payment|Mark as reconciled)$/ }).first()).toBeVisible()
  await expect(completion.getByRole('button', { name: 'Mark as reconciled', exact: true }).and(completion.page().locator(':enabled'))).toHaveCount(0)
}

/** An unavailable payment step is itself a completion guard; it must stay disabled. */
export async function expectPaymentCompletionBlocked(page: Page) {
  const entry = page.getByRole('group', { name: 'Payment steps', exact: true }).getByRole('button', { name: /^(Record payment|Reconcile|Reopen)$/ })
  if (await entry.isDisabled()) {
    await expect(entry).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Mark as reconciled', exact: true })).toHaveCount(0)
  } else {
    const panel = await openPaymentTask(page, 'complete')
    await expectReconcileBlocked(panel)
  }
}

/** Answers a guided stage question: "Yes", then the confirmation method and the inputs that method shows. */
export async function answerStage(form: Locator, yes: string, method: string, fields: Record<string, string>) {
  await form.getByRole('radio', { name: new RegExp(`^${yes}`) }).check()
  await form.getByRole('radio', { name: method, exact: true }).check()
  for (const [label, value] of Object.entries(fields)) {
    if (await form.locator(`[data-note-label=${JSON.stringify(label)}]`).count()) await fillNote(form, label, value)
    else await form.getByRole('textbox', { name: label, exact: true }).fill(value)
  }
}

/** Notes are edited in a modal outside the owning form, then saved with that form's action. */
export async function fillNote(scope: Page | Locator, label: string, value: string) {
  const page = 'page' in scope ? scope.page() : scope
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: label, exact: true }) })
  // Required-note validation can already have opened the editor.
  if (!await dialog.isVisible()) await scope.locator(`[data-note-label=${JSON.stringify(label)}]`).getByRole('button').click()
  await dialog.getByRole('tab', { name: 'Write', exact: true }).click()
  await dialog.getByRole('textbox', { name: label, exact: true }).fill(value)
  await dialog.getByRole('button', { name: 'Done', exact: true }).click()
}

/** Check the retained note value without opening or editing its portalled editor. */
export async function expectNote(page: Page, label: string, value: string) {
  await expect(page.locator(`[data-note-label=${JSON.stringify(label)}] .note-field-validity`)).toHaveValue(value)
}

export async function allocationOption(panel: Locator, name: string) {
  await panel.getByRole('button', { name: 'Allocation options', exact: true }).click()
  await panel.page().getByRole('dialog', { name: 'Allocation options', exact: true }).getByRole('button', { name, exact: true }).click()
}
