import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useState } from 'react'
import type { Proposal, ReviewDecision, WorkflowServices } from './workflow.ts'
import GroupImpact from './GroupImpact.tsx'

const decisions: { value: ReviewDecision; label: string }[] = [
  { value: 'approve', label: 'Approve whole correction group' }, { value: 'return_changes', label: 'Return for changes' },
  { value: 'reject', label: 'Reject proposal — issue remains' }, { value: 'preserve_original', label: 'Reject and preserve original conclusion after checks' }, { value: 'withdraw', label: 'Withdraw unapproved proposal' },
]
const permission = { approve: 'approve', return_changes: 'return_changes', reject: 'reject', preserve_original: 'preserve_original', withdraw: 'withdraw' } as const
export default function ProposalReviewPanel({ proposal, actorId, locked, basisCurrent = true, onReview, onRevise }: { proposal: Proposal; actorId: string; locked: boolean; basisCurrent?: boolean; onReview: (input: Parameters<WorkflowServices['review']>[0]) => void; onRevise?: () => void }) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [decision, setDecision] = useState<ReviewDecision>('return_changes')
  const [checked, setChecked] = useState(false)
  const independent = actorId !== proposal.submitter_id && !proposal.editor_ids.includes(actorId)
  const options = decisions.filter(item => proposal.permissions[permission[item.value]] && (item.value !== 'approve' && item.value !== 'preserve_original' || independent && basisCurrent))
  const active = proposal.state === 'pending'
  const selected = options.some(item => item.value === decision) ? decision : options[0]?.value
  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (locked || !active || !selected) return
    if (!reason.trim() || !checked) { setError('Provide a reason and confirm you reviewed the complete group.'); return }
    if ((selected === 'approve' || selected === 'preserve_original') && (!independent || proposal.preview.cases.some(item => item.archived))) { setError('A qualified independent reviewer and restored affected Cases are required.'); return }
    onReview({ operation_id: '', proposal_id: proposal.id, expected_version: proposal.version, decision: selected, reason: reason.trim() })
  }
  return <section className="workflow-panel" aria-label={`Correction proposal ${proposal.id}`}><h3>Fixed proposal {proposal.id} · {proposal.state.replace(/_/g, ' ')}</h3>
    <p>Version {proposal.version} · Submitter {proposal.submitter_id} · Material editors {proposal.editor_ids.join(', ') || 'None recorded'}</p>
    {active && !independent && <p role="alert">You submitted or edited this proposal version. You cannot approve your own financial changes, even if another person submitted them.</p>}
    {active && proposal.independence_error && <p role="alert">{proposal.independence_error}</p>}
    {!basisCurrent && (active || proposal.state === 'needs_update') && <p role="alert">The source or allocation basis changed. This fixed version cannot be approved; refresh the impact and submit a new version. Original amounts and the draft are retained.</p>}
    {proposal.decision_reason && <div><strong>Decision reason</strong><NoteContent value={proposal.decision_reason} format="markdown" /></div>}
    {proposal.state === 'returned' && <p>Amend your retained draft and submit a new fixed version. The original issue remains open.</p>}
    {proposal.state === 'rejected' && <p>This proposal is closed. The underlying issue remains unresolved.</p>}
    {proposal.state === 'preserved' && <p>The service revalidated and preserved the original conclusion. Original financial amounts are unchanged.</p>}
    {proposal.state === 'needs_update' && <p>The basis changed. Retain the draft, refresh the impact and explicitly resubmit; this fixed version cannot be edited or partially approved.</p>}
    {['returned', 'rejected', 'needs_update'].includes(proposal.state) && onRevise && <button className="button" type="button" disabled={locked} onClick={onRevise}>Revise this fixed proposal</button>}
    <GroupImpact value={proposal.preview} proposalState={proposal.state} />
    {active && options.length > 0 && <form aria-label={`Review fixed proposal ${proposal.id}`} onSubmit={submit}>
      <fieldset disabled={locked}><legend>Review outcome</legend><label>Decision<select value={selected} onChange={event => { setDecision(event.target.value as ReviewDecision); setChecked(false) }}>{options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
        <NoteField label="Decision reason" value={reason} onChange={setReason} required disabled={locked} />
        <label><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />I reviewed every affected Case and the complete fixed version.</label>
        <button className="button primary">Record explicit review outcome</button>
      </fieldset>{error && <p role="alert">{error}</p>}
    </form>}
  </section>
}
