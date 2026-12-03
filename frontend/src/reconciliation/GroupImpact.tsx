import { NoteContent } from '../ui/RichNote.tsx'
import { reconciliationMoney } from './view.ts'
import type { GroupPreview, Proposal } from './workflow.ts'
import CheckRow from './CheckRow.tsx'

const recordedOutcomes: Partial<Record<Proposal['state'], string>> = {
  applied: 'Applied — allocation updated',
  returned: 'Not applied — returned for changes',
  rejected: 'Not applied — rejected',
  preserved: 'Not applied — original conclusion preserved',
  withdrawn: 'Not applied — withdrawn',
}

export default function GroupImpact({ value, proposalState }: { value: GroupPreview; proposalState?: Proposal['state'] }) {
  const recordedOutcome = proposalState && recordedOutcomes[proposalState]
  const differences = value.cases.filter(item => item.variance && /[1-9]/.test(item.variance.amount))
  return <section className="workflow-section" aria-label="Whole-group impact"><h4>Whole-group impact</h4>
    {!recordedOutcome && (differences.length ? <div className="allocation-differences" role="region" aria-label="Allocation differences">{differences.map(item => <div key={item.case_id}><strong>{item.subject}</strong><p className="allocation-difference-amount">{reconciliationMoney(item.variance, true)}</p><dl className="workflow-summary"><div><dt>Expected</dt><dd>{reconciliationMoney(item.expected)}</dd></div><div><dt>Allocated</dt><dd>{reconciliationMoney(item.after)}</dd></div></dl><p>Next: Follow up or review</p></div>)}</div> : value.cases.length > 0 && value.cases.every(item => item.variance !== null) ? <CheckRow>Matches expected</CheckRow> : <p>Difference — comparison is not established.</p>)}
    <p>{recordedOutcome && 'Frozen proposal amounts · '}Allocated: {reconciliationMoney(value.allocated)}{/[1-9]/.test(value.remaining.amount) && <> · Remaining unallocated: {reconciliationMoney(value.remaining)}</>}</p>
    <p>{recordedOutcome ? `Recorded outcome: ${recordedOutcome}. The amounts below retain the fixed proposal at the time of submission.` : value.requires_review ? 'Independent Supervisor approval required. Pending review reserves no money.' : 'Confirm the complete group. Partial allocation is allowed; the group is applied atomically.'}</p>
    {value.issues.length > 0 && <>{recordedOutcome && <p>Issues recorded with this fixed version:</p>}<ul role={recordedOutcome ? undefined : 'alert'}>{value.issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul></>}
    <div className="workflow-table-wrap"><table className="workflow-impact"><thead><tr><th>Case</th><th>Expected</th><th>Before</th><th>After</th><th>Variance</th><th>{recordedOutcome ? 'Recorded outcome' : 'Effect'}</th></tr></thead><tbody>{value.cases.map(item => <tr key={item.case_id}><th scope="row"><a href={`/cases/${item.case_id}`}>{item.subject}</a></th><td data-label="Expected">{reconciliationMoney(item.expected)}</td><td data-label="Before">{reconciliationMoney(item.before)}</td><td data-label="After">{reconciliationMoney(item.after)}</td><td data-label="Variance">{reconciliationMoney(item.variance, true)}</td><td data-label={recordedOutcome ? 'Recorded outcome' : 'Effect'}>{item.archived && <strong>{recordedOutcome ? 'Archived in the fixed preview. ' : 'Archived — Restore and revalidate first. '}</strong>}{item.changed ? recordedOutcome || item.state_effect : 'Unchanged — no automatic recheck'}<NoteContent value={`${recordedOutcome ? 'Original impact reason: ' : ''}${item.reason}`} format="markdown" caseId={item.case_id} /></td></tr>)}</tbody></table></div>
    <p>Fully allocated does not mean reconciled. Correction approval does not accept any resulting difference.</p>
  </section>
}
