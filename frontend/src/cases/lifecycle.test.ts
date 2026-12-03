import assert from 'node:assert/strict'
import { test } from 'vitest'
import { blockerSummary, inputsChanged, nextStep, historyKind, historyTitle, lifecycleStages, stageProgress } from './lifecycle.ts'

test('marks earlier stages complete, the current stage, and later stages upcoming', () => {
  const progress = stageProgress('Submitted to HR', ['Payroll Processing', 'Approved'])
  assert.equal(progress.index, 2)
  assert.deepEqual(progress.steps.map(step => step.state), ['complete', 'complete', 'current', 'upcoming', 'upcoming', 'upcoming'])
  assert.deepEqual(progress.next, { kind: 'action', label: 'Confirm payroll processing', target: 'Payroll Processing' })
})

test('takes the next step only from the moves the server allows', () => {
  assert.equal(stageProgress('Approved', ['Requested']).next.kind, 'waiting')
  assert.equal(stageProgress('Requested').next.label, 'Awaiting Approved')
  assert.deepEqual(stageProgress('Paid', ['Payroll Processing']).next, { kind: 'waiting', label: 'Awaiting reconciliation' })
})

test('a reconciled case is complete with no current step', () => {
  const progress = stageProgress('Reconciled')
  assert.equal(progress.complete, true)
  assert.ok(progress.steps.every(step => step.state === 'complete'))
  assert.equal(progress.next.kind, 'done')
})

test('an unrecognised stage is reported instead of guessed', () => {
  const progress = stageProgress('On hold')
  assert.equal(progress.known, false)
  assert.equal(progress.index, -1)
  assert.ok(progress.steps.every(step => step.state === 'upcoming'))
  assert.equal(progress.next.kind, 'unknown')
  assert.equal(lifecycleStages.length, 6)
})

test('summarises blockers without trusting their shape', () => {
  assert.deepEqual(blockerSummary(false, []), { count: 0, first: null, more: 0 })
  assert.deepEqual(blockerSummary(true, [{ id: 1, description: '  Waiting for HR letter ' }, { id: 2, description: 'Missing timesheet' }]), { count: 2, first: 'Waiting for HR letter', more: 1 })
  assert.deepEqual(blockerSummary(true, [{ id: 3 }]), { count: 1, first: null, more: 0 })
  assert.deepEqual(blockerSummary(true, undefined), { count: 1, first: null, more: 0 })
})

test('names history events in business language', () => {
  assert.equal(historyTitle('case.created', {}), 'Case created')
  assert.equal(historyTitle('case.updated', { agreed_rate: { old: '60.00', new: '70.00' } }), 'Details updated')
  assert.equal(historyTitle('case.stage_changed', { stage: { old: 'Requested', new: 'Approved' } }), 'Moved to Approved')
  assert.equal(historyTitle('case.stage_changed', { stage: { old: 'Approved', new: 'Requested' } }), 'Moved back to Requested')
  assert.equal(historyTitle('case.blocker_resolved', { blocker_resolved: { old: false, new: true } }), 'Blocker resolved')
  assert.equal(historyTitle('case.reassigned', {}), 'Reassigned')
  assert.equal(historyKind('case.blocker_added', {}), 'blocker')
  assert.equal(historyKind('case.outcome_recorded', {}), 'outcome')
})

test('a result is stale only when the inputs it used changed', async () => {
  const { inputsChanged } = await import('./lifecycle.ts')
  const saved = { approved_hours: '10.00', agreed_rate: '60.00', work_start_date: '2026-10-01', work_end_date: '2026-10-02' }
  assert.equal(inputsChanged({ ...saved, approved_hours: '10' }, saved), false)
  assert.equal(inputsChanged({ ...saved, agreed_rate: '70.00' }, saved), true)
  assert.equal(inputsChanged({ ...saved, work_end_date: null }, saved), true)
})

test('the next step follows blockers, inputs, calculation and then the stage', async () => {
  const { nextStep } = await import('./lifecycle.ts')
  const saved = { approved_hours: '10.00', agreed_rate: '60.00', work_start_date: '2026-10-01', work_end_date: '2026-10-02' }
  const valid = { inputs: saved, validation: { status: 'valid' } }
  const base = { stage: 'Requested', allowedNext: ['Approved'], blockers: { count: 0, first: null, more: 0 }, missing: [], calculation: valid, saved }
  assert.equal(nextStep({ ...base, blockers: { count: 2, first: 'Letter missing', more: 1 } }).title, 'Resolve 2 blockers')
  assert.equal(nextStep({ ...base, missing: ['Agreed rate', 'End date'] }).title, 'Add 2 missing inputs')
  assert.equal(nextStep({ ...base, calculation: null }).button, 'Calculate')
  assert.equal(nextStep({ ...base, calculation: { ...valid, inputs: { ...saved, agreed_rate: '50.00' } } }).button, 'Recalculate')
  assert.equal(nextStep({ ...base, calculation: { ...valid, validation: { status: 'review_required' } } }).action, 'review-calculation')
  assert.deepEqual([nextStep(base).action, nextStep(base).target], ['move', 'Approved'])
  assert.equal(nextStep({ ...base, stage: 'Paid', allowedNext: ['Payroll Processing'] }).title, 'Awaiting reconciliation')
  assert.equal(nextStep({ ...base, stage: 'Reconciled', allowedNext: [] }).title, 'Case complete')
  assert.equal(nextStep({ ...base, stage: 'On hold' }).action, 'history')
})

test('historyTitle handles invalid stages and backward moves', () => {
  const invalidResult = historyTitle('case.stage_changed', { 
    stage: { old: 'invalid_stage', new: 'also_invalid' } 
  });
  assert.ok(invalidResult.includes('Moved to'));
});

test('historyKind handles changes object containing stage without explicit event type', () => {
  const stageKind = historyKind('case.updated', { stage: { old: 'approved', new: 'requested' } });
  assert.strictEqual(stageKind, 'stage');

  const detailsKind = historyKind('case.updated', {});
  assert.strictEqual(detailsKind, 'details');

  const otherKind = historyKind('case.unknown_event', {});
  assert.strictEqual(otherKind, 'other');
});

test('covers remaining edge cases for history, inputs and next steps', () => {
  assert.equal(stageProgress('On hold').next.kind, 'unknown')
  assert.equal(historyTitle('case.', {}), 'Case activity')

  assert.equal(historyKind('case.updated', { stage: { old: 'a', new: 'b' } }), 'stage')

  assert.equal(inputsChanged(
    { approved_hours: 'abc', agreed_rate: null, work_start_date: null, work_end_date: null },
    { approved_hours: 'abc', agreed_rate: null, work_start_date: null, work_end_date: null }
  ), false)
  assert.equal(inputsChanged(
    { approved_hours: 'abc', agreed_rate: null, work_start_date: null, work_end_date: null },
    { approved_hours: 'def', agreed_rate: null, work_start_date: null, work_end_date: null }
  ), true)
  const base = { stage: 'Requested', allowedNext: [], blockers: { count: 0, first: null, more: 0 }, missing: [], calculation: { inputs: { approved_hours: '1', agreed_rate: '1', work_start_date: null, work_end_date: null }, validation: { status: 'valid' } }, saved: { approved_hours: '1', agreed_rate: '1', work_start_date: null, work_end_date: null } }
  assert.equal(nextStep(base).tone, 'waiting')
})

test('historyKind handles every specific event type', () => {
  assert.equal(historyKind('case.created', {}), 'created')
  assert.equal(historyKind('case.blocker_resolved', {}), 'resolved')
  assert.equal(historyKind('case.blocker_added', {}), 'blocker')
  assert.equal(historyKind('case.outcome_recorded', {}), 'outcome')
  assert.equal(historyKind('case.stage_changed', {}), 'stage')
  assert.equal(historyKind('case.updated', {}), 'details')
})

test('nextStep handles singular/plural blockers and specific calculation states', () => {
  const base = { 
    stage: 'Requested', allowedNext: ['Approved'], 
    missing: [], saved: { approved_hours: '1', agreed_rate: '1', work_start_date: null, work_end_date: null } 
  }
  const singleBlocker = nextStep({ 
    ...base, 
    blockers: { count: 1, first: null, more: 0 }, 
    calculation: { inputs: base.saved, validation: { status: 'valid' } } 
  })
  assert.equal(singleBlocker.title, 'Resolve the blocker')
  assert.equal(singleBlocker.detail, 'A blocker is open on this case.')
  const singleMissing = nextStep({ 
    ...base, 
    blockers: { count: 0, first: null, more: 0 },
    missing: ['Agreed rate'],
    calculation: { inputs: base.saved, validation: { status: 'valid' } } 
  })
  assert.equal(singleMissing.title, 'Add 1 missing input')
  const calcUndefined = nextStep({ 
    ...base, 
    blockers: { count: 0, first: null, more: 0 },
    calculation: undefined
  })
  assert.equal(calcUndefined.title, 'Checking the calculation…')
  const calcNull = nextStep({ 
    ...base, 
    blockers: { count: 0, first: null, more: 0 },
    calculation: null
  })
  assert.equal(calcNull.title, 'Calculate the Above EA amount')
})

test('historyTitle handles outcome recorded events with stage moves', () => {
  const result = historyTitle('case.outcome_recorded', { 
    stage: { old: 'Requested', new: 'Approved' } 
  });
  assert.equal(result, 'Outcome recorded · moved to Approved')
})