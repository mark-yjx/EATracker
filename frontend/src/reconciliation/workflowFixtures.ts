/** Synthetic integration data only. Never used by the production adapter. */
import type { AllocationWorkspace, DetailedComparison, GroupPreview, WorkflowServices, OperationResult, Proposal } from './workflow.ts'
import { NetworkError } from '../api/http.ts'
const money = (amount: string) => ({ amount, currency: 'AUD' })
export const sampleWorkspace = (): AllocationWorkspace => ({
  payment_id: 'synthetic-source-42', source_version: 'source-v1', allocation_version: 1,
  source_label: 'Synthetic Above EA payment', source_reference: 'Synthetic ledger · transaction 42 · retained row 1',
  amount: money('3600.00'), allocated: money('0.00'), remaining: money('3600.00'), source_state: 'usable', source_explanation: 'Positive AUD source. Partial allocation is permitted.',
  current_lines: [], candidates: [1, 2, 3].map(id => ({ case_id: id, subject: `Synthetic Case ${id}`, expected: money('1000.00'), confirmed: money('0.00') })),
  draft: { id: 'private-draft-42', version: 1, source_version: 'source-v1', allocation_version: 1, lines: [{ case_id: 1, amount: '1000.00', attribution: 'Synthetic obligation reference A' }, { case_id: 2, amount: '1200.00', attribution: 'Synthetic obligation reference B' }], reason: 'Allocate the evidenced partial group; retain the remaining balance.' },
  proposals: [], can_edit: true,
})
export const samplePreview = (): GroupPreview => ({
  id: 'fixed-preview-1', draft_version: 1, source_version: 'source-v1', allocation_version: 1,
  allocated: money('2200.00'), remaining: money('1400.00'), requires_review: false, issues: [], can_confirm: true,
  cases: [{ case_id: 1, subject: 'Synthetic Case 1', expected: money('1000.00'), before: money('0.00'), after: money('1000.00'), variance: money('0.00'), state_effect: 'Review current findings; no automatic Paid transition', reason: 'Explicit attribution A', changed: true, archived: false }, { case_id: 2, subject: 'Synthetic Case 2', expected: money('1000.00'), before: money('0.00'), after: money('1200.00'), variance: money('200.00'), state_effect: 'Overpayment requires handling; not automatically accepted', reason: 'Explicit attribution B', changed: true, archived: false }, { case_id: 3, subject: 'Synthetic Case 3', expected: money('1000.00'), before: money('0.00'), after: money('0.00'), variance: null, state_effect: 'Unchanged', reason: 'No dependency changed', changed: false, archived: false }],
})
export const sampleProposal = (): Proposal => ({ id: 'proposal-42', version: 1, state: 'pending', submitter_id: 'submitter', editor_ids: ['editor'], preview: { ...samplePreview(), requires_review: true }, permissions: { approve: true, return_changes: true, reject: true, preserve_original: true, withdraw: false }, independence_error: null, decision_reason: null })
export const sampleDetails = (): DetailedComparison => ({
  case_id: 1, case_version: 1, current: true, monetary_result: 'Comparable difference: AUD −0.01', handling_status: 'Difference accepted — amount retained', stage: 'Paid — reconciliation not completed',
  sections: [
    { key: 'identity', fields: [{ key: 'recipient', label: 'Employee zID', expected: 'z0000042', actual: 'z0000042', status: 'match', explanation: 'Synthetic source recipient, independent of processing owner.' }, { key: 'project', label: 'Program / Chartfield', expected: 'SYNTHETIC-PROJECT-A', actual: null, status: 'unknown', explanation: 'Missing project attribution prevents completion even when amounts agree.' }] },
    { key: 'money', fields: [{ key: 'amount', label: 'Comparable Above EA amount', expected: 'AUD 1000.00', actual: 'AUD 999.99', status: 'accepted_difference', explanation: 'Actual − Expected = AUD −0.01. Accepted explanation does not alter either amount.' }] },
    { key: 'timing', fields: [{ key: 'period', label: 'Work period', expected: '1 Oct 2026 – 15 Oct 2026', actual: '1 Oct 2026 – 15 Oct 2026', status: 'match', explanation: 'Same evidenced period; historical lateness remains visible separately.' }] },
    { key: 'evidence', fields: [{ key: 'source', label: 'Transaction evidence', expected: 'SYN-OBLIGATION-42', actual: 'SYN-TRANSACTION-42 · row 1', status: 'match', explanation: 'Original row retained. Not an email receipt or payment request.' }] },
  ], references: [{ label: 'Source version', value: 'source-v1' }, { label: 'Allocation version', value: '1' }, { label: 'Calculation version', value: '1' }],
})

export function createSyntheticWorkflow(options: { actor: string; loseNextReply: boolean; changeSource: boolean }) {
  let workspace = sampleWorkspace()
  workspace.proposals = [sampleProposal()]
  const operations = new Map<string, OperationResult>()
  const services: WorkflowServices = {
    workspace: async () => {
      if (options.changeSource) { workspace = { ...workspace, source_version: 'source-v2' }; options.changeSource = false }
      return structuredClone(workspace)
    },
    saveDraft: async input => {
      if (input.expected_draft_version !== workspace.draft?.version) throw new Error('Draft changed. Load the private saved version.')
      workspace.draft = { id: workspace.draft.id, version: workspace.draft.version + 1, source_version: input.source_version, allocation_version: input.allocation_version, lines: input.lines, reason: input.reason }
      operations.set(input.operation_id, { id: input.operation_id, state: 'succeeded', message: 'Synthetic private draft retained.' })
      return structuredClone(workspace.draft)
    },
    preview: async draft => {
      if (draft.source_version !== workspace.source_version) throw new Error('Source changed. Retain the draft and refresh its basis.')
      // This models a fixture service, not a production client-side balance authority.
      if (draft.lines.some(line => !/^\d+(\.\d{1,2})?$/.test(line.amount))) throw new Error('Unsupported monetary precision.')
      const cents = (amount: string) => { const [whole, part = ''] = amount.split('.'); return BigInt(whole) * 100n + BigInt(part.padEnd(2, '0')) }
      const decimal = (value: bigint) => {
        const magnitude = value < 0n ? -value : value
        return `${value < 0n ? '-' : ''}${magnitude / 100n}.${(magnitude % 100n).toString().padStart(2, '0')}`
      }
      const total = draft.lines.reduce((sum, line) => sum + cents(line.amount), 0n)
      return { ...samplePreview(), draft_version: draft.version, source_version: draft.source_version, allocation_version: draft.allocation_version, id: `preview-${draft.version}`, allocated: money(decimal(total)), remaining: money(decimal(360000n - total)), issues: total > 360000n ? ['Source balance exceeded. The complete group is blocked.'] : [], can_confirm: total <= 360000n }
    },
    confirm: async input => {
      const result: OperationResult = { id: input.operation_id, state: 'succeeded', message: 'Synthetic group confirmed once. No real payment was changed.' }
      operations.set(input.operation_id, result)
      if (options.loseNextReply) { options.loseNextReply = false; throw new NetworkError('Synthetic lost reply after commit. Recover the original operation.') }
      return result
    },
    review: async input => {
      if (['approve', 'preserve_original'].includes(input.decision) && ['editor', 'submitter'].includes(options.actor)) throw new Error('Independent reviewer required.')
      const state = { approve: 'applied', return_changes: 'returned', reject: 'rejected', preserve_original: 'preserved', withdraw: 'withdrawn' } as const
      workspace.proposals = workspace.proposals.map(proposal => ({ ...proposal, state: state[input.decision], version: proposal.version + 1, decision_reason: input.reason }))
      const result: OperationResult = { id: input.operation_id, state: 'succeeded', message: `Synthetic outcome: ${state[input.decision]}. Financial difference acceptance remains separate.` }
      operations.set(input.operation_id, result); return result
    },
    operation: async id => operations.get(id) ?? { id, state: 'unknown', message: 'Outcome unconfirmed; no replacement write is allowed.' },
  }
  return services
}
