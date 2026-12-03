import assert from 'node:assert/strict'
import { test } from 'vitest'
import { accountAccess, canOpenArea, capabilityKey, requestedArea } from './auth/access.ts'
import type { Identity } from './api/auth.ts'

const identity = (capabilities: string[]): Identity => ({ user: { id: 'test', username: 'test', display_name: 'Test', active: true }, operations_team_id: null, capabilities })

test('capabilities stay independent and combined users see both areas', () => {
  const ops = identity(['operations']), admin = identity(['account_admin']), combined = identity(['account_admin', 'operations'])
  assert.deepEqual(accountAccess(ops).areas, ['Workspace', 'Reconciliation', 'Payroll', 'Insights', 'Imports', 'Settings & Policies'])
  assert.deepEqual(accountAccess(admin).areas, ['Accounts', 'Settings & Policies'])
  assert.equal(canOpenArea(admin, 'Workspace'), false)
  assert.equal(canOpenArea(ops, 'Accounts'), false)
  assert.deepEqual(accountAccess(combined).areas, ['Workspace', 'Reconciliation', 'Payroll', 'Insights', 'Imports', 'Accounts', 'Settings & Policies'])
  assert.equal(canOpenArea(admin, 'Reconciliation'), false)
  assert.equal(accountAccess(combined).label, 'Operations · Account administration')
  assert.equal(accountAccess(combined).descriptions.length, 2)
})
test('unknown capabilities never grant known application access', () => {
  assert.deepEqual(accountAccess(identity(['superuser', 'cases.read'])).areas, [])
  assert.equal(accountAccess(null).label, 'No application access')
  assert.equal(capabilityKey(identity(['operations', 'account_admin'])), capabilityKey(identity(['account_admin', 'operations', 'operations'])))
})
test('existing main rule administration remains independent of Ops and account administration', () => {
  const rules = identity(['ea_rule_admin'])
  assert.deepEqual(accountAccess(rules).areas, ['EA rules'])
  assert.equal(canOpenArea(rules, 'Workspace'), false)
  assert.equal(canOpenArea(rules, 'Accounts'), false)
  assert.equal(canOpenArea(identity(['operations', 'account_admin']), 'EA rules'), false)
  assert.equal(requestedArea({ pathname: '/', search: '?view=imports' }), 'Imports')
  assert.equal(requestedArea({ pathname: '/', search: '?view=ea-rules' }), 'EA rules')
  assert.equal(requestedArea({ pathname: '/accounts', search: '?view=imports' }), 'Accounts')
})
test('direct entry is explicit so a denied URL is not silently replaced by an allowed area', () => {
  assert.equal(requestedArea({ pathname: '/accounts', search: '' }), 'Accounts')
  assert.equal(requestedArea({ pathname: '/', search: '?view=workspace' }), 'Workspace')
  assert.equal(requestedArea({ pathname: '/', search: '?view=accounts' }), 'Accounts')
  assert.equal(requestedArea({ pathname: '/', search: '?view=Imports' }), null)
})
