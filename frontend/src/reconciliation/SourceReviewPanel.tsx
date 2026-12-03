import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useEffect, useState } from 'react'
import { request } from '../api/http.ts'
import type { OperationResult, WorkflowServices } from './workflow.ts'
import { useFinancialOperation } from './useFinancialOperation.ts'
import OperationFeedback from './OperationFeedback.tsx'

type SourceValues = { amount?: string | null; currency?: string | null; paid_at?: string | null; business?: Record<string, string | null> }
type SourceReview = {
  source_token: string; allocation_version: number; effective: SourceValues; issues: string[]
  affected_cases: { id: number; subject: string; stage: string; after_stage: string; archived: boolean }[]
  rows: { id: string; outcome: string; values: SourceValues }[]
  history: { version: number; status: string; reason: string; actor_id: string; created_at: string }[]
  proposals: { id: string; version: number; row_id: string; status: string; reason: string; can_review: boolean; current: boolean }[]
}

export default function SourceReviewPanel({ paymentId, services, scope, onChanged }: { paymentId: string; services: WorkflowServices; scope: string; onChanged: () => void }) {
  const [data, setData] = useState<SourceReview | null>(null)
  const [selected, setSelected] = useState('')
  const [reason, setReason] = useState('')
  const [checked, setChecked] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const base = `/api/actual-payments/${paymentId}/source-review`
  const operation = useFinancialOperation(`${scope}:source-review:${paymentId}`, services, () => { setRevision(value => value + 1); setChecked(false); onChanged() })
  useEffect(() => {
    const controller = new AbortController()
    request<SourceReview>('GET', base, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) { setData(value); setError('') } }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Source review could not be loaded.') })
    return () => controller.abort()
  }, [base, revision])
  if (!data) return error ? <p role="alert">{error}</p> : null
  const chosen = data.rows.find(row => row.id === selected)
  const fields = (value: SourceValues) => ({ amount: value.amount, currency: value.currency, paid_at: value.paid_at, ...value.business })
  const original = fields(data.effective)
  const renderDiff = (values: SourceValues) => {
    const proposed = fields(values)
    return <div className="source-evidence-table"><table>
      <thead><tr><th>Field</th><th>Current evidence</th><th>Proposed evidence</th></tr></thead>
      <tbody>{[...new Set([...Object.keys(original), ...Object.keys(proposed)])].map(key => {
        const before = original[key as keyof typeof original]
        const after = proposed[key as keyof typeof proposed]
        const same = before === after
        return <tr key={key}><th>{key.replace(/_/g, ' ')}</th>
          <td data-label="Current evidence">{before ?? 'Unknown'}</td>
          <td data-label="Proposed evidence"><span className={`field-result ${before == null || after == null ? 'is-unknown' : same ? 'is-match' : 'is-mismatch'}`}>
            {same ? '✓ Unchanged: ' : 'Δ Changed: '}{after ?? 'Unknown'}
          </span></td>
        </tr>
      })}</tbody>
    </table></div>
  }
  return <details className="workflow-panel"><summary>Review conflicting source evidence</summary><section className="source-evidence-review" aria-label="Source evidence correction">
    <p>Choose a retained delivery. Another Supervisor must review the fixed selection. Original deliveries remain in history; approval does not change allocations or complete a Case.</p>
    {error && <p role="alert">{error}</p>}
    {data.issues.length > 0 && <p role="status">Source issues: {data.issues.join(', ')}</p>}
    <label>Retained source version<select aria-label="Retained source version" value={selected} disabled={operation.blocked} onChange={event => { setSelected(event.target.value); setChecked(false) }}><option value="">Select retained evidence</option>{data.rows.map((row, index) => <option key={row.id} value={row.id}>Delivery {index + 1} · {row.values.amount ?? 'Unknown'} {row.values.currency ?? ''} · {row.outcome}</option>)}</select></label>
    {chosen && renderDiff(chosen.values)}
    <h4>Affected Cases</h4>
    <p>Allocations retain their amounts. Current comparisons require an explicit recheck; completion and difference approval remain separate.</p>
    {data.affected_cases?.length ? <ul>{data.affected_cases.map(item => <li key={item.id}>{item.subject}: {item.stage} → {item.after_stage}{item.archived ? ' · Supervisor must Restore before approval' : ' · Recheck source evidence'}</li>)}</ul> : <p>No current allocations or completed conclusions depend on this source.</p>}
    <NoteField label="Source decision reason" value={reason} onChange={setReason} required maxLength={2000} disabled={operation.blocked} />
    <label><input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)} />I checked the retained evidence and all affected Cases.</label>
    <button className="button" disabled={!chosen || !reason.trim() || !checked || operation.blocked} onClick={() => void operation.run(id => request<OperationResult>('POST', `${base}/proposals`, { body: { operation_id: id, row_id: selected, source_token: data.source_token, allocation_version: data.allocation_version, reason } }), 'source-submit')}>Submit fixed source correction</button>
    {data.proposals.map(proposal => <section key={proposal.id} aria-label={`Source proposal ${proposal.id}`}>
      <div><strong>Source review: {proposal.status}</strong><NoteContent value={proposal.reason} format="markdown" /></div>
      {data.rows.find(row => row.id === proposal.row_id) && renderDiff(data.rows.find(row => row.id === proposal.row_id)!.values)}
      {proposal.status === 'pending' && <>
        {!proposal.current && <p role="alert">Source or allocation changed. Submit a new fixed selection after reviewing current evidence.</p>}
        {!proposal.can_review && <p>An independent Supervisor must review this selection.</p>}
        {(['approve', 'reject'] as const).map(decision => <button className="button" key={decision} disabled={!proposal.can_review || (decision === 'approve' && !proposal.current) || !checked || !reason.trim() || operation.blocked} onClick={() => void operation.run(id => request<OperationResult>('POST', `${base}/decisions`, { body: { operation_id: id, proposal_id: proposal.id, expected_version: proposal.version, decision, reason } }), `source-${decision}:${proposal.id}`)}>{decision === 'approve' ? 'Approve source correction' : 'Reject source correction'}</button>)}
      </>}
    </section>)}
    {!!data.history?.length && <details><summary>Source decision history</summary><ol>{data.history.map(event => <li key={event.version}>{event.status} · {event.actor_id}<NoteContent value={event.reason} format="markdown" /></li>)}</ol></details>}
    <OperationFeedback operation={operation} />
  </section></details>
}
