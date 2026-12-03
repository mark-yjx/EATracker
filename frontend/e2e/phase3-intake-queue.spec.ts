import { fillNote } from './case-ui'
import { test, expect, type Page } from '@playwright/test'

// Real sign-in and real pages. The three endpoints the backend does not serve yet (payment sources, payment-evidence
// preview, email extraction) are answered by fixtures, so this checks the screens and their narrow layout, not those APIs.

async function signIn(page: Page, username: string) {
  await page.goto('/')
  await page.getByLabel('Username', { exact: true }).fill(username)
  await page.getByLabel('Password', { exact: true }).fill('synthetic-ci-e2e-only')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

const sourceCase = (id: number, extra: Record<string, unknown> = {}) => ({
  case_id: id, payment_id: `SYN-${id}`, subject: `Synthetic queue case ${id}`, stage: 'Paid', allocated_amount: '100.00', matching: 'matched', amount: 'agrees', handling: 'none', reconciled: false,
  archived: false, owner_display_name: 'Synthetic owner', owner_needs_assignment: false, original_due_date: null, ...extra,
})

test('the payment source queue shows each Case result and archived work awaiting Restore, and fits a narrow screen', async ({ page }) => {
  await page.route('**/api/payment-sources**', route => route.fulfill(json({
    total: 1, limit: 20, offset: 0,
    items: [{
      id: 'source-1', source_name: 'Synthetic ledger', source_context: 'October', amount_basis: 'total_pay', coverage_status: 'complete', currency: 'AUD', payment_date: '2026-10-20',
      total_amount: '300.00', allocated_amount: '300.00', unallocated_amount: '0.00', usable: true, issues: [],
      cases: [sourceCase(1, { reconciled: true }), sourceCase(2, { amount: 'differs', handling: 'in_review' }), sourceCase(3, { archived: true, owner_needs_assignment: true, owner_display_name: null, original_due_date: '2026-10-01', handling: 'needs_evidence' })],
    }],
  })))
  await signIn(page, 'ci-e2e-ops')
  await page.goto('/?view=workspace')
  await page.getByRole('link', { name: 'Payment sources', exact: true }).click()
  const entry = page.getByLabel('Source Synthetic ledger October')
  await entry.getByRole('button', { name: 'View details for Synthetic ledger October', exact: true }).click()
  await expect(entry).toContainText('In progress · 1 of 3 Cases reconciled')
  await expect(entry).toContainText('Fully allocated')
  const second = entry.getByRole('rowgroup', { name: 'Case #2', exact: true })
  await expect(second.locator('[data-label=Matching]')).toHaveText('Matched')
  await expect(second.locator('[data-label="Amount check"]')).toHaveText('Amount differs')
  await expect(second.locator('[data-label=Handling]')).toHaveText('In review')
  await expect(entry).toContainText('a Supervisor must Restore this Case')
  await expect(entry).toContainText('Needs assignment')
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await noOverflow(page)).toBe(true)
  await expect(page.getByRole('link', { name: 'Upload payment evidence' })).toBeVisible()
})

test('a payment evidence preview needs an explicit keep-separate decision and fits a narrow screen', async ({ page }) => {
  const row = (id: string, extra: Record<string, unknown> = {}) => ({
    row_id: id, row_number: 1, location: `Row ${id}`, status: 'new', selectable: true, selected_by_default: true, requires_decision: false, original: {}, values: { amount: '100.00' }, normalizations: [],
    errors: {}, issues: [], provenance: {}, external_row_id: null, reliable_identity: true, match_payment_id: null, similar_payment_ids: [], similar_row_numbers: [], case_matches: [], decision: null, actual_payment_id: null, ...extra,
  })
  await page.route('**/api/payment-intake/batch-1', route => route.fulfill(json({
    id: 'batch-1', status: 'previewed', file_name: 'synthetic-ledger.csv', file_format: 'csv', source_name: 'Synthetic ledger', source_context: 'October', source_kind: 'synthetic', amount_basis: 'unknown',
    currency: null, period_start: null, period_end: null, cutoff_at: null, coverage_status: 'unknown', source_sha256: 'x', email_message_id: null, review_note: null, row_count: 2, counts: {},
    rows: [row('new'), row('dup', { status: 'possible_duplicate', requires_decision: true, selected_by_default: false, similar_row_numbers: [1] })],
    created_at: '2026-10-30T00:00:00Z', expires_at: '2099-01-01T00:00:00Z', confirmed_at: null, import_id: null,
  })))
  await signIn(page, 'ci-e2e-ops')
  await page.goto('/?view=imports&source=payments&payment_batch=batch-1')
  const record = page.getByRole('button', { name: 'Record selected evidence' })
  await expect(record).toBeEnabled()
  await page.getByRole('checkbox', { name: /Row dup/ }).check()
  await expect(record).toBeDisabled()
  await page.getByRole('checkbox', { name: /Keep separate/ }).check()
  await expect(record).toBeEnabled()
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await noOverflow(page)).toBe(true)
})

test('an extracted request is shown with its source and is previewed only after it is confirmed', async ({ page }) => {
  await signIn(page, 'ci-e2e-ops')
  await page.goto('/?view=imports&source=email')
  await page.getByRole('button', { name: 'Send sample email' }).click()
  await expect(page.getByRole('region', { name: 'Original email', exact: true })).toBeVisible()
  const emailId = new URL(page.url()).searchParams.get('email')!
  await page.route(`**/api/email-intake/${emailId}/extraction`, route => route.fulfill(json({
    message_id: emailId, source_sha256: 'a'.repeat(64), extraction_version: 'synthetic-v1', status: 'review_required', issues: [],
    candidates: [{
      id: 'candidate-1', part_id: 'part-1', classification: 'expected_request', classification_reason: 'Labelled as a payment request', issues: [], match_status: 'no_match', matches: [],
      proposed_case_values: { subject: 'Synthetic extracted request' },
      fields: { subject: [{ raw: 'Synthetic extracted request', suggested: 'Synthetic extracted request', alternatives: [], issues: [], source: { part_id: 'part-1', filename: 'request.eml', page: null, row: null, line: 3, cell: null, snippet: 'Title: Synthetic extracted request' } }] },
    }],
  })))
  await page.reload()
  const candidate = page.getByLabel('Candidate candidate-1')
  await expect(candidate).toContainText('Expected payment request')
  await expect(candidate).toContainText('Confirm that this is an expected payment request.')
  await candidate.getByRole('checkbox', { name: /expected payment request/ }).check()
  await fillNote(candidate, 'Classification and correction note', 'Checked against the synthetic email')
  await expect(candidate.getByText('Confirm that this is an expected payment request.')).toHaveCount(0)
  await page.setViewportSize({ width: 390, height: 844 })
  expect(await noOverflow(page)).toBe(true)
})
