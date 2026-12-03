import PaymentHelp from './PaymentHelp.tsx'
import CheckRow from './CheckRow.tsx'
import type { DetailedComparison, FieldCheck } from './workflow.ts'
import type { ReconciliationSnapshot } from './view.ts'
import { displayVariance, reconciliationMoney } from './view.ts'
import './workflow.css'
import { formatDate, formatTimestamp } from '../dateTime.ts'
const fieldValue = (value: string | null, type?: 'date' | 'timestamp') => value === null ? 'Not supplied' : type === 'date' ? formatDate(value) : type === 'timestamp' ? formatTimestamp(value) : value

const labels = { identity: 'Identity and attribution', money: 'Money', timing: 'Timing', evidence: 'Original evidence' }
const statuses = { match: '✓ Matched', mismatch: '✕ Difference', unknown: '? Missing or uncertain', not_comparable: '— Not comparable', accepted_difference: '✓ Difference accepted; amount retained' }
export function fallbackComparison(snapshot: ReconciliationSnapshot): DetailedComparison {
  const variance = displayVariance(snapshot)
  return { case_id: snapshot.case_id, case_version: 0, current: false, monetary_result: snapshot.comparison.explanation, handling_status: snapshot.difference_reviewed ? 'Accepted difference — amounts retained' : 'Review current findings', stage: 'See Case stage', references: [{ label: 'Saved calculation version', value: String(snapshot.expected.calculation_version ?? 'Unknown') }, { label: 'Comparison version', value: String(snapshot.run_version) }], sections: [
    { key: 'identity', fields: ['Payment recipient (not processing owner)', 'Employee zID', 'Program / Chartfield', 'External Payment Reference', 'Payroll ticket / obligation'].map((label, index) => ({ key: `identity-${index}`, label, expected: null, actual: null, status: 'unknown' as const, explanation: 'Field-level attribution checks have not been supplied by the service. Monetary agreement does not establish identity.' })) },
    { key: 'money', fields: [{ key: 'amount', label: 'Expected versus confirmed actual', expected: reconciliationMoney(snapshot.expected.amount), actual: reconciliationMoney(snapshot.actual.amount), status: variance ? snapshot.comparison.kind === 'equal' ? 'match' : snapshot.difference_reviewed ? 'accepted_difference' : 'mismatch' : 'not_comparable', explanation: `Actual − Expected: ${reconciliationMoney(variance, true)}. ${snapshot.comparison.explanation}` }] },
    { key: 'timing', fields: [{ key: 'period', label: 'Covered payment period', expected: null, actual: snapshot.coverage.period, status: 'unknown', explanation: snapshot.coverage.explanation }] },
    { key: 'evidence', fields: snapshot.sources.map(source => ({ key: source.id, label: `${source.source} · row ${source.source_row}`, expected: null, actual: `${source.reference} · ${source.allocation}`, status: source.allocation === 'candidate' ? 'unknown' : 'not_comparable', explanation: source.explanation })) },
  ] }
}
export default function FieldComparisonPanel({ value, caseId }: { value: DetailedComparison; caseId: number }) {
  if (value.case_id !== caseId) return <p role="alert">The field comparison belongs to another Case.</p>
  return <section className="workflow-panel" aria-label="Expected and actual field comparison">
    <h3>Expected and actual details</h3>
    {!value.current && <p role="status">Current field verification is incomplete or out of date. Refresh before completing reconciliation.</p>}
    <dl className="workflow-summary"><div><dt>Monetary result</dt><dd>{value.monetary_result}</dd></div><div><dt>Handling status</dt><dd>{value.handling_status}</dd></div><div><dt>Case stage</dt><dd>{value.stage}</dd></div></dl>
    <PaymentHelp title="About independent payment checks">Money, identity, timing and evidence are independent checks. Accepting a difference never changes its amount or completes the Case.</PaymentHelp>
    {value.sections.map(section => {
      const passed = section.fields.filter(field => field.status === 'match' || field.status === 'accepted_difference')
      const problems = section.fields.filter(field => field.status !== 'match' && field.status !== 'accepted_difference')
      const rows = (fields: FieldCheck[]) => <div className="workflow-table-wrap"><table className="workflow-comparison"><thead><tr><th>Field</th><th>Expected</th><th>Actual</th><th>Result and explanation</th></tr></thead><tbody>{fields.map(field => <tr key={field.key}><th scope="row">{field.label}</th><td data-label="Expected">{fieldValue(field.expected, field.value_type)}</td><td data-label="Actual">{fieldValue(field.actual, field.value_type)}</td><td data-label="Result and explanation"><strong className={`field-result is-${field.status}`}>{statuses[field.status]}</strong><p>{field.explanation}</p></td></tr>)}</tbody></table></div>
      return <section key={section.key} className="workflow-section" aria-label={labels[section.key]}><h4>{labels[section.key]}</h4>
      {problems.length > 0 && rows(problems)}
      {passed.length > 0 && <><CheckRow>{passed.length} {passed.length === 1 ? 'check needs' : 'checks need'} no action</CheckRow><details><summary>View passed checks and retained differences</summary>{rows(passed)}</details></>}
    </section>})}
    <details><summary>Technical details</summary><dl className="workflow-summary">{value.references.map((ref, i) => <div key={i}><dt>{ref.label}</dt><dd>{ref.value}</dd></div>)}</dl></details>
  </section>
}
