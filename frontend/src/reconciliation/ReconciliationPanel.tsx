import { useId } from 'react'
import Icon from '../ui/Icon.tsx'
import { formatDate, formatTimestamp as formatDateTime, formatTimestamp as formatDateTimeSeconds } from '../dateTime.ts'
import { basisLabels, comparisonLabels, displayVariance, reconciliationMoney, type ReconciliationViewState } from './view.ts'
import './reconciliation.css'

export default function ReconciliationPanel({ state, onRefresh }: {
  state: ReconciliationViewState
  onRefresh?: () => void
}) {
  const id = useId()
  const snapshot = state.kind === 'ready' || state.kind === 'stale' ? state.snapshot : null
  const included = snapshot?.sources.filter(row => row.allocation === 'included').length ?? 0
  const open = snapshot?.findings.filter(finding => finding.state === 'open') ?? []
  const variance = snapshot ? displayVariance(snapshot) : null
  const unsupported = snapshot && !variance && ['equal', 'under', 'over', 'missing'].includes(snapshot.comparison.kind)
  const status = snapshot ? comparisonLabels[unsupported ? 'unknown' : snapshot.comparison.kind] : null

  return <section className="reconciliation-panel surface" aria-labelledby={`${id}-heading`} aria-busy={state.kind === 'loading'}>
    <header className="reconciliation-header">
      <div><p className="reconciliation-eyebrow">Payment review</p><h2 id={`${id}-heading`}>Expected, actual & variance</h2></div>
      {onRefresh && <button type="button" className="button subtle" disabled={state.kind === 'loading'} onClick={onRefresh}>
        <Icon name="refresh" size={16} />Refresh comparison
      </button>}
    </header>

    {state.kind === 'loading' && <p className="reconciliation-empty" role="status">Loading payment comparison…</p>}
    {state.kind === 'unavailable' && <div className="reconciliation-empty"><Icon name="info" /><div><h3>Comparison not available</h3><p>{state.explanation}</p></div></div>}
    {state.kind === 'error' && <div className="reconciliation-notice is-attention" role="alert"><Icon name="warning" /><div><h3>Could not load the comparison</h3><p>{state.explanation}</p></div></div>}
    {state.kind === 'stale' && <div className="reconciliation-notice is-attention" role="alert"><Icon name="history" /><div><h3>Earlier result — refresh before reviewing</h3><p>{state.explanation}</p></div></div>}

    {snapshot && status && <>
      <div className={`reconciliation-notice is-${state.kind === 'stale' ? 'pending' : status.tone}`}>
        <Icon name={state.kind === 'stale' ? 'history' : status.tone === 'ok' ? 'check' : status.tone === 'attention' ? 'warning' : 'clock'} />
        <div><h3>{state.kind === 'stale' ? `Earlier finding: ${status.label}` : status.label}</h3><p>{unsupported
          ? 'The supplied values do not establish a complete, comparable Above EA result in the same currency. Review the basis and coverage before interpreting a difference.'
          : snapshot.comparison.explanation}</p></div>
      </div>
      {snapshot.difference_reviewed && state.kind === 'ready' && <p className="reconciliation-notice is-pending" role="status">Difference approved by Supervisor · Amount retained</p>}
      <dl className="reconciliation-amounts">
        <div><dt>Expected</dt><dd>{reconciliationMoney(snapshot.expected.amount)}</dd>
          <p>{snapshot.expected.basis ? basisLabels[snapshot.expected.basis] : 'Payment basis not confirmed'}</p>
          <small>{snapshot.expected.calculation_version === null ? 'No saved calculation' : `Saved calculation v${snapshot.expected.calculation_version}`}</small>
        </div>
        <div><dt>Actual</dt><dd>{reconciliationMoney(snapshot.actual.amount)}</dd>
          <p>{snapshot.actual.source ?? 'No actual-payment source supplied'}</p>
          <small>{snapshot.actual.basis ? basisLabels[snapshot.actual.basis] : 'Source payment basis not confirmed'} · {included ? `${included} included ${included === 1 ? 'row' : 'rows'}` : 'No rows included'}</small>
        </div>
        <div className={`reconciliation-variance is-${variance && state.kind !== 'stale' ? status.tone : 'pending'}`}><dt>Variance</dt><dd>{reconciliationMoney(variance, true)}</dd>
          <p>{variance ? 'Actual minus expected' : 'A comparable result is not available yet'}</p>
        </div>
      </dl>

      <div className="reconciliation-context">
        <div><span className={`reconciliation-tag is-${snapshot.coverage.status === 'complete' ? 'ok' : 'pending'}`}><Icon name={snapshot.coverage.status === 'complete' ? 'check' : 'clock'} size={14} />
          {snapshot.coverage.status === 'complete' ? 'Complete coverage' : snapshot.coverage.status === 'partial' ? 'Partial coverage' : 'Coverage unknown'}</span>
          <p>{snapshot.coverage.explanation}</p>
        </div>
        <dl><div><dt>Covered period</dt><dd>{snapshot.coverage.period ?? 'Not supplied'}</dd></div>
          <div><dt>Data cutoff</dt><dd>{snapshot.coverage.cutoff ? formatDateTime(snapshot.coverage.cutoff) : 'Not supplied'}</dd></div></dl>
      </div>

      <section className="reconciliation-findings" aria-labelledby={`${id}-findings`}>
        <div className="reconciliation-subhead"><h3 id={`${id}-findings`}>Items to review</h3><span>{open.length} open</span></div>
        {!snapshot.findings.length && <p className="reconciliation-muted">No findings in this result.</p>}
        <ul>{snapshot.findings.map(finding => <li key={finding.id}>
          <Icon name={finding.state === 'reviewed' ? 'check' : finding.blocking ? 'warning' : 'info'} size={18} />
          <div><div className="reconciliation-finding-title"><h4>{finding.title}</h4><span className={`reconciliation-tag is-${finding.state === 'reviewed' ? 'pending' : 'attention'}`}>
            {finding.state === 'reviewed' ? 'Reviewed · finding retained' : finding.blocking ? 'Needs follow-up' : 'Review needed'}
          </span></div><p>{finding.explanation}</p>
            {!!finding.source_row_ids.length && <p className="reconciliation-evidence">Source rows: {finding.source_row_ids.join(', ')}</p>}
          </div>
        </li>)}</ul>
      </section>

      <details className="reconciliation-sources">
        <summary>Inspect source payment rows <span>({snapshot.sources.length})</span></summary>
        {!snapshot.sources.length ? <p className="reconciliation-muted">No source rows are attached to this result.</p>
          : <ul>{snapshot.sources.map(row => <li key={row.id}>
            <div className="reconciliation-source-head"><strong>{row.id}</strong><span className={`reconciliation-tag is-${row.allocation === 'included' ? 'ok' : 'pending'}`}>
              {row.allocation === 'included' ? 'Included in actual' : row.allocation === 'candidate' ? 'Candidate — not counted' : 'Excluded — not counted'}
            </span></div>
            <dl><div><dt>Amount</dt><dd>{reconciliationMoney(row.amount)}</dd></div><div><dt>Payment date</dt><dd>{row.paid_on ? formatDate(row.paid_on) : 'Not supplied'}</dd></div>
              <div><dt>Source</dt><dd>{row.source} · row {row.source_row}</dd></div><div><dt>Payment reference</dt><dd>{row.reference}</dd></div></dl>
            <p>{row.explanation}</p>
          </li>)}</ul>}
      </details>
      <details className="reconciliation-basis">
        <summary>Comparison basis & recorded run</summary>
        <dl><div><dt>Payment reference</dt><dd>{snapshot.payment_reference}</dd></div>
          <div><dt>Calculation rule</dt><dd>{snapshot.expected.rule_version ?? 'Not supplied'}</dd></div>
          <div><dt>Matching rule</dt><dd>{snapshot.comparison.rule_version ?? 'Not confirmed'}</dd></div>
          <div><dt>Amount tolerance</dt><dd>{reconciliationMoney(snapshot.comparison.tolerance)}</dd></div>
          <div><dt>Run</dt><dd>{snapshot.run_id} · version {snapshot.run_version}</dd></div>
          <div><dt>Recorded at</dt><dd>{formatDateTimeSeconds(snapshot.generated_at)}</dd></div></dl>
      </details>
    </>}
  </section>
}
