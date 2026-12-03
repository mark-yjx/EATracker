import { test } from 'vitest'
import assert from 'node:assert/strict'
import { emptyInvestigationDraft, investigationErrors } from '../reconciliation/investigation.ts'

test('an investigation needs evidence and a meaningful note without treating whitespace as content', () => {
  const draft = emptyInvestigationDraft()
  assert.deepEqual(Object.keys(investigationErrors(draft)), ['note', 'evidence_reference'])
  assert.deepEqual(Object.keys(investigationErrors({ ...draft, note: '  ', evidence_reference: '\n' })), ['note', 'evidence_reference'])
  assert.deepEqual(investigationErrors({ ...draft, note: 'Checked the two instalments.', evidence_reference: 'Source rows 3 and 8' }), {})
})
test('finance follow-up needs a contact and never offers a resolved/reconciled state', () => {
  for (const status of ['awaiting_finance', 'awaiting_payment'] as const) {
    const draft = { ...emptyInvestigationDraft(), status, note: 'Awaiting a response.', evidence_reference: 'CORR-001' }
    assert.ok(investigationErrors(draft).finance_contact)
    assert.deepEqual(investigationErrors({ ...draft, finance_contact: 'Finance operations' }), {})
  }
  assert.ok(investigationErrors({ ...emptyInvestigationDraft(), status: 'reconciled' as never }).status)
})
