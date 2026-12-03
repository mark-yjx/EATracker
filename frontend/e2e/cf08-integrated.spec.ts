import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { openCasePanel, openPaymentTask, expectReconcileBlocked, fillNote } from './case-ui.ts'
import { signIn, setupCalculatedCase, uploadFinalPayment, ok, writeHeaders } from './phase3-release-helpers.ts'
import { captureLoaded } from './cf08-ready.ts'
import { chooseFilter } from './filter-controls.ts'

test('CF08 combined normal flow: loaded workspace, four explicit commands, no required prose', async ({ page }, info) => {
  await signIn(page)
  const record = await setupCalculatedCase(page, randomUUID())
  const source = await uploadFinalPayment(page, record, randomUUID())
  await page.goto(`/?view=workspace&show=all&q=${encodeURIComponent(record.subject)}`)
  await captureLoaded(page, info, 'workspace', page.getByText(record.subject, { exact: true }).first())
  const actions = { commands: [] as string[], routeNavigations: 0, caseSectionNavigation: 0, taskNavigation: 0, rowActions: 0, fieldEntries: 0, checkboxes: 0, requiredNarratives: 0 }
  await page.goto(`/cases/${record.id}?payment_source=${source.paymentId}#case-payment-review`); actions.routeNavigations++
  await openCasePanel(page, 'case-payment-review'); actions.caseSectionNavigation++
  await openPaymentTask(page, 'allocate'); actions.taskNavigation++
  const panel = page.getByRole('region', { name: 'Source allocation', exact: true })
  await expect(panel.getByRole('button', { name: 'Split across Cases', exact: true })).toBeVisible()

  // The guided allocation form starts with this Case's line; no row action is needed.
  await panel.getByLabel('Allocation amount 1 (AUD)', { exact: true }).fill('400.00'); actions.fieldEntries++
  await expect(panel.getByRole('combobox', { name: /^Attribution basis 1/ })).toHaveValue('source_identifier')
  await expect(panel.getByLabel('Attribution evidence 1', { exact: true })).toHaveCount(0)
  await expect(panel.getByLabel('Whole-group reason', { exact: true })).not.toBeVisible()
  await panel.getByRole('button', { name: 'Check allocation', exact: true }).click()
  actions.commands.push('Check allocation')
  const drawer = page.getByRole('dialog', { name: 'Check allocation', exact: true })
  await captureLoaded(page, info, 'allocation-check', drawer.getByText('Matches expected', { exact: true }))
  expect((await ok(await page.request.get(`/api/actual-payments/${source.paymentId}/allocation`))).allocated).toBe('0.00')
  await expect(drawer.getByRole('button', { name: 'Confirm allocation', exact: true })).toBeDisabled()
  await drawer.getByRole('checkbox').check(); actions.checkboxes++
  await drawer.getByRole('button', { name: 'Confirm allocation', exact: true }).click()
  actions.commands.push('Confirm allocation')
  await expect(drawer).toHaveCount(0)
  await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}/reconciliation`))).snapshot?.comparison.kind).toBe('equal')
  expect((await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Payroll Processing')
  await openPaymentTask(page, 'complete'); actions.taskNavigation++
  const completion = page.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
  await completion.getByRole('checkbox').first().check(); actions.checkboxes++
  await completion.getByRole('button', { name: 'Record payment', exact: true }).click()
  actions.commands.push('Record payment')
  await expect(completion.getByRole('button', { name: 'Mark as reconciled', exact: true })).toBeEnabled()
  await completion.getByRole('button', { name: 'Mark as reconciled', exact: true }).click()
  actions.commands.push('Mark as reconciled')
  await expect.poll(async () => (await ok(await page.request.get(`/api/cases/${record.id}`))).stage).toBe('Reconciled')
  await openPaymentTask(page, 'evidence')
  await captureLoaded(page, info, 'completed', page.getByRole('region', { name: 'Current payment assessment', exact: true }))
  expect(actions.commands).toHaveLength(4)
  await info.attach('observed-actions-allocation-to-completion', { body: Buffer.from(JSON.stringify({ ...actions, scope: 'After source selection; import and fixture setup excluded, navigation/field/checkbox actions reported separately', viewport: page.viewportSize() }, null, 2)), contentType: 'application/json' })
})

test('CF08 stale evidence blocks completion and direct role bypass', async ({ page }, info) => {
  await signIn(page)
  const record = await setupCalculatedCase(page, randomUUID())
  const source = await uploadFinalPayment(page, record, randomUUID())
  const { allocatePaymentToCase } = await import('./payment-allocation.ts')
  await allocatePaymentToCase(page.request, await writeHeaders(page), source.paymentId, record.id, '400.00')
  await page.goto(`/cases/${record.id}?payment_source=${source.paymentId}#case-payment-review`)
  await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'complete')
  const completion = page.getByRole('region', { name: 'Evidenced payment and reconciliation completion', exact: true })
  await completion.getByRole('checkbox').first().check()
  await completion.getByRole('button', { name: 'Record payment', exact: true }).click()
  await expect(completion.getByRole('button', { name: 'Mark as reconciled', exact: true })).toBeEnabled()
  const current = await ok(await page.request.get(`/api/cases/${record.id}`))
  await ok(await page.request.patch(`/api/cases/${record.id}`, { headers: await writeHeaders(page), data: { expected_version: current.version, approved_hours: '11.00', reason: 'Synthetic CF08 saved evidence changed' } }))
  await page.reload(); await openCasePanel(page, 'case-payment-review')
  await openPaymentTask(page, 'complete')
  await expectReconcileBlocked(completion)
  await captureLoaded(page, info, 'stale-blocked', completion.getByText('Resolve current comparison blockers:', { exact: false }))
  const denied = await page.request.post(`/api/settings/policies/drafts/${randomUUID()}/preview`, { headers: await writeHeaders(page), data: { expected_draft_version: 0, expected_policy_version: 0, values: { kind: 'ps_code', required_from_stage: null, decision_reference: 'Synthetic denied' }, reason: 'Synthetic denied role test', effective_at: null } })
  expect(denied.status()).toBe(403)
})

test('CF08 redesigned settings: Admin preview, Operations read-only, disconnected extension explicit', async ({ page, browser }, info) => {
  await signIn(page, 'ci-e2e-admin')
  await page.goto('/?view=settings')
  await expect(page.getByRole('heading', { name: 'Settings & Policies', exact: true })).toBeVisible()
  const before = await ok(await page.request.get('/api/settings/policies'))
  const amount = before.policies.find((row: { kind: string }) => row.kind === 'review').values.threshold === '1000.01' ? '1000.02' : '1000.01'
  await page.getByRole('button', { name: 'Change Difference review', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'Change Difference review', exact: true })
  await chooseFilter(editor, 'Amount basis', 'Absolute payment difference')
  await editor.getByLabel('Currency', { exact: true }).fill('AUD')
  await editor.getByLabel('Threshold amount', { exact: true }).fill(amount)
  await chooseFilter(editor, 'Boundary', 'At or above (≥)')
  await editor.getByLabel('Decision reference', { exact: true }).fill('Synthetic CF08 evidence only')
  await fillNote(editor, 'Reason for change', 'Synthetic combined preview')
  await editor.getByRole('button', { name: 'Check change', exact: true }).click()
  const preview = editor.getByRole('region', { name: 'Exact policy change', exact: true })
  await captureLoaded(page, info, 'policy-preview', preview)
  await expect(editor.getByRole('button', { name: 'Confirm change', exact: true })).toBeDisabled()
  await preview.getByRole('checkbox').check()
  await editor.getByRole('button', { name: 'Confirm change', exact: true }).click()
  await expect(editor.getByRole('status')).toContainText('Policy change recorded')
  const after = await ok(await page.request.get('/api/settings/policies'))
  expect(after.effective_versions.review).toBe(before.latest_versions.review + 1)
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin, viewport: page.viewportSize()! })
  try {
    const reader = await context.newPage(); await signIn(reader)
    await reader.goto('/?view=settings')
    await expect(reader.getByRole('heading', { name: 'Settings & Policies', exact: true })).toBeVisible()
    await expect(reader.getByRole('button', { name: /^Change (Difference|Delayed|PS)/ })).toHaveCount(0)
    await reader.getByRole('tab', { name: 'Verification', exact: true }).click()
    const verification = reader.getByRole('tabpanel', { name: 'Verification', exact: true })
    await expect(verification).toContainText('Not connected')
    await captureLoaded(reader, info, 'policy-readonly-extension', verification)
  } finally { await context.close() }
})


test('CF08 six individual staff replicas log in with isolated sessions and no Admin', async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000)
  const password = process.env.CF08_STAFF_PASSWORD
  if (!password) throw new Error('Provision local replicas with seed_cf08_staff and CF08_STAFF_PASSWORD')
  const identities: { username: string; id: string; capabilities: string[] }[] = []
  for (const [role, count] of [['supervisor', 2], ['operations', 4]] as const) {
    for (let n = 1; n <= count; n++) {
      const username = `staff-e2e-${role}-${n}`
      const context = await browser.newContext({ baseURL, viewport: info.project.use.viewport })
      try {
        const page = await context.newPage()
        await page.goto('/')
        await page.getByLabel('Username', { exact: true }).fill(username)
        await page.getByLabel('Password', { exact: true }).fill(password)
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'Cases & follow-ups', level: 1, exact: true })).toBeVisible()
        const identity = await ok(await page.request.get('/api/me'))
        expect(identity.user.username).toBe(username)
        expect(identity.capabilities.includes('case_supervisor')).toBe(role === 'supervisor')
        expect(identity.capabilities).not.toContain('account_admin')
        identities.push({ username, id: identity.user.id, capabilities: identity.capabilities })
        if (n === 1) await captureLoaded(page, info, `staff-${role}-workspace`, page.getByRole('group', { name: 'Attention filter' }))
      } finally { await context.close() }
    }
  }
  expect(new Set(identities.map(row => row.id)).size).toBe(6)
  await info.attach('staff-status-local-replicas-only', { body: Buffer.from(JSON.stringify({ scope: 'local_test_replicas', hostedStaffCreated: false, staffEntryVerified: false, loginVerified: identities }, null, 2)), contentType: 'application/json' })
})


test('CF08 enforced policy cutover rejects all legacy writes without publishing', async ({ page }) => {
  await signIn(page, 'ci-e2e-admin')
  const before = await ok(await page.request.get('/api/settings/policies'))
  const headers = await writeHeaders(page)
  const writes = [
    ['/api/review-policy/confirmation', { expected_version: 0, submission_id: randomUUID(), amount_basis: 'absolute_variance', currency: 'AUD', threshold: '100.00', boundary: 'greater_than_or_equal', confirmation_reference: 'Synthetic cutover check', reason: 'Synthetic blocked legacy write' }],
    ['/api/review-policy', { expected_version: 1, submission_id: randomUUID(), threshold: '150.00', reason: 'Synthetic blocked legacy write' }],
    ['/api/late-payment-policy', { expected_version: 0, follow_up_after_days: 4, reason: 'Synthetic blocked legacy write' }],
  ] as const
  for (const [path, data] of writes) {
    const response = await page.request.put(path, { headers, data })
    expect(response.status(), await response.text()).toBe(409)
    expect((await response.json()).error.code).toBe('POLICY_PREVIEW_REQUIRED')
  }
  const after = await ok(await page.request.get('/api/settings/policies'))
  expect(after.latest_versions).toEqual(before.latest_versions)
  expect(after.effective_versions).toEqual(before.effective_versions)
})
