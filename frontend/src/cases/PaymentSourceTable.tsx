import { useId, useState, type CSSProperties } from 'react'
import type { PaymentSource, SourceCase } from '../api/paymentSources.ts'
import { assessmentLabels } from '../reconciliation/assessment.ts'
import { formatMoney } from '../money.ts'
import { formatDeadline } from '../dateTime.ts'
import Icon from '../ui/Icon.tsx'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'
import { caseNeeds, caseStates, isActionable, sourceOutcome, unallocatedText } from './sourceQueue.ts'
import { caseDetailPath } from './routes.ts'

const money = (amount: string | null, currency: string | null) => amount === null ? 'Unknown' : formatMoney(amount, { currency: currency ?? 'AUD' }) ?? `${amount} ${currency ?? ''}`.trim()
const BASIS: Record<string, string> = { above_ea_supplement: 'Above EA supplement', above_ea: 'Above EA supplement', total_pay: 'Total pay', agreed_amount: 'Total agreed payment', base_ea: 'Base EA payment', unknown: 'Not stated' }
const Warning = () => <span className="ps-warning-emoji" aria-hidden="true">⚠️</span>

function LinkedCaseRows({ item, source, returnTo }: { item: SourceCase; source: PaymentSource; returnTo: string }) {
  const states = caseStates(item)
  const needs = caseNeeds(item)
  const href = `${caseDetailPath(item.case_id)}?return=${encodeURIComponent(returnTo)}&payment_source=${encodeURIComponent(source.id)}#case-payment-review`
  return <tbody className="ps-linked-case" aria-label={`Case #${item.case_id}`}>
    <tr className="ps-case-row">
      <th scope="row" data-label="Case" className="ps-case-title"><a href={href}>{item.subject}</a><span className="ps-cell-note">#{item.case_id}</span></th>
      <td data-label="Payment ID" className="ps-payment-id">{item.payment_id}</td>
      <td data-label="Stage"><span className={`ps-stage${item.stage === 'Reconciled' ? ' is-done' : ''}`}>{item.stage === 'Reconciled' && <AnimatedCheck size={18} />}{item.stage}</span>{item.archived && <span className="ps-cell-note">Archived</span>}</td>
      <td data-label="Allocated" className="ps-money-cell">{money(item.allocated_amount, source.currency)}</td>
      <td data-label="Matching">{states.matching}</td>
      <td data-label="Amount check">{states.amount}</td>
      <td data-label="Handling">{states.handling}</td>
      <td data-label="Owner">{item.owner_display_name ?? 'No owner recorded'}</td>
      <td data-label="Original due" className="ps-date-cell">{item.original_due_date ? <time dateTime={item.original_due_date}>{formatDeadline(item.original_due_date)}</time> : <span className="ps-muted">Not set</span>}</td>
      <td data-label="Action" className="ps-case-action"><a className="button" href={href} aria-label={`Open Case #${item.case_id}`}>Open case<Icon name="arrow" size={14} /></a></td>
    </tr>
    {(item.assessment || item.reconciled || needs.length > 0) && <tr className="ps-case-notes"><td colSpan={10}>
      <div className="ps-case-note-content">
        {(item.assessment || item.reconciled) && <dl className="ps-case-review">
          {item.assessment && <div><dt>Payment review</dt><dd>{assessmentLabels[item.assessment.state]}</dd></div>}
          {item.reconciled && <div className="is-done"><dt>Reconciliation</dt><dd><AnimatedCheck size={18} />Reconciled</dd></div>}
        </dl>}
        {needs.length > 0 && <ul className="ps-issues" aria-label={`Attention needed for Case #${item.case_id}`}>{needs.map(need => <li key={need} role="note"><Warning /><span>{need}</span></li>)}</ul>}
      </div>
    </td></tr>}
  </tbody>
}

function SourceRows({ source, index, returnTo, onOpen }: { source: PaymentSource; index: number; returnTo: string; onOpen: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false)
  const detailsId = useId()
  const outcome = sourceOutcome(source)
  const actionable = isActionable(source)
  const fullyAllocated = unallocatedText(source) === 'Fully allocated'
  const needs = source.cases.filter(item => caseNeeds(item).length > 0).length
  const toggle = () => setExpanded(value => !value)
  return <tbody className={`ps-source-group${expanded ? ' is-expanded' : ''}${actionable ? ' needs-action' : ''}${outcome.reconciled ? ' is-done' : ''}`} style={{ '--i': Math.min(index, 8) } as CSSProperties} aria-label={`Source ${source.source_name} ${source.source_context}`}>
    <tr className="ps-source-row">
      <th scope="row" data-label="Source" className="ps-source-name"><div className="ps-source-label"><Icon name="file" size={18} /><span><strong>{source.source_name}</strong><span className="ps-cell-note">{source.source_context}</span></span></div></th>
      <td data-label="Paid on" className="ps-date-cell">{source.payment_date ? <time dateTime={source.payment_date}>{formatDeadline(source.payment_date)}</time> : <span className="ps-muted">Not stated</span>}</td>
      <td data-label="Total" className="ps-money-cell">{money(source.total_amount, source.currency)}</td>
      <td data-label="Allocated" className="ps-money-cell">{money(source.allocated_amount, source.currency)}</td>
      <td data-label="Unallocated" className={`ps-money-cell${fullyAllocated ? ' is-ok' : ' is-warn'}`}>{money(source.unallocated_amount, source.currency)}{fullyAllocated && <span className="ps-cell-note">Fully allocated</span>}</td>
      <td data-label="Coverage"><span className={`ps-coverage is-${source.coverage_status}`}>{source.coverage_status === 'complete' ? 'Complete' : source.coverage_status === 'partial' ? 'Partial' : 'Unknown'}</span></td>
      <td data-label="Review status" className="ps-review-cell">
        <span className={`ps-status${actionable ? ' is-action' : outcome.reconciled ? ' is-done' : ''}`}>{actionable && <Warning />}{source.assessment ? assessmentLabels[source.assessment.state] : actionable ? 'Needs action' : 'No action needed'}</span>
        {!source.usable && <span className="ps-cell-note is-warn">Source cannot be used yet</span>}
        {source.issues.length > 0 && <button type="button" className="ps-issue-link" aria-controls={detailsId} aria-expanded={expanded} onClick={() => setExpanded(true)}><Warning />{source.issues.length} source {source.issues.length === 1 ? 'issue' : 'issues'}</button>}
      </td>
      <td data-label="Linked Cases" className="ps-linked-count">
        <span className="ps-count-value">{outcome.reconciled && <AnimatedCheck size={20} />}{source.cases.length} {source.cases.length === 1 ? 'Case' : 'Cases'}</span>
        <span className={`ps-cell-note${outcome.reconciled ? ' is-ok' : ''}`}>{source.cases.length ? `${source.cases.filter(item => item.reconciled).length} of ${source.cases.length} reconciled` : 'None linked'}</span>
        {needs > 0 && <span className="ps-cell-note is-warn">{needs} {needs === 1 ? 'Case needs' : 'Cases need'} attention</span>}
      </td>
      <td data-label="Action" className="ps-row-actions"><button className="button ps-open" aria-label="Allocate or review source" onClick={() => onOpen(source.id)}>Allocate / review<Icon name="arrow" size={14} /></button><button className="ps-details-toggle" type="button" aria-label={`${expanded ? 'Hide' : 'View'} details for ${source.source_name} ${source.source_context}`} aria-expanded={expanded} aria-controls={detailsId} onClick={toggle}>{expanded ? 'Hide details' : 'View details'}<Icon name="chevron" size={14} /></button></td>
    </tr>
    <tr className="ps-details-row" aria-hidden={!expanded}><td colSpan={9}>
      <div id={detailsId} className="ps-expand-grid" inert={!expanded}><div className="ps-expand-inner"><section className="ps-source-details" aria-label={`Details for ${source.source_name}`}>
        <header className="ps-detail-head"><h3>Source details</h3><p className={`ps-outcome${outcome.reconciled ? ' is-done' : ''}`}>{outcome.reconciled ? <AnimatedCheck size={23} animate={expanded} /> : <Icon name={source.cases.length ? 'flow' : 'link'} size={16} />}{outcome.label}</p></header>
        <dl className="ps-detail-facts"><div><dt>Amount basis</dt><dd>{BASIS[source.amount_basis] ?? source.amount_basis.replace(/_/g, ' ')}</dd></div><div><dt>Source usable</dt><dd>{source.usable ? 'Yes' : 'Needs review'}</dd></div></dl>
        {source.issues.length > 0 && <ul className="ps-issues" aria-label="Source issues">{source.issues.map((issue, issueIndex) => <li key={issueIndex} role="note"><Warning /><span>{issue}</span></li>)}</ul>}
        {source.cases.length > 0 ? <div className="ps-linked-section"><h4>Linked Cases <span>{source.cases.length}</span></h4><div className="ps-case-table-wrap"><table className="ps-case-table" role="table">
          <caption className="sr-only">Linked Cases for {source.source_name}: allocations, checks, owners and original deadlines.</caption>
          <colgroup><col /><col className="ps-case-col-payment" /><col className="ps-case-col-stage" /><col className="ps-case-col-allocated" /><col className="ps-case-col-matching" /><col className="ps-case-col-amount" /><col className="ps-case-col-handling" /><col className="ps-case-col-owner" /><col className="ps-case-col-due" /><col className="ps-case-col-action" /></colgroup>
          <thead><tr><th scope="col">Case</th><th scope="col">Payment ID</th><th scope="col">Stage</th><th scope="col">Allocated</th><th scope="col">Matching</th><th scope="col">Amount check</th><th scope="col">Handling</th><th scope="col">Owner</th><th scope="col">Original due</th><th scope="col">Action</th></tr></thead>
          {source.cases.map(item => <LinkedCaseRows key={item.case_id} item={item} source={source} returnTo={returnTo} />)}
        </table></div></div> : <p className="ps-unlinked">No Case is linked yet. Use Allocate / review to link this payment.</p>}
      </section></div></div>
    </td></tr>
  </tbody>
}

export default function PaymentSourceTable({ sources, returnTo, onOpen }: { sources: PaymentSource[]; returnTo: string; onOpen: (id: string) => void }) {
  return <div className="ps-table-wrap"><table className="ps-table" role="table">
    <caption className="sr-only">Payment sources: dates, total and allocated amounts, coverage, review status and linked Cases.</caption>
    <colgroup><col className="ps-col-source" /><col className="ps-col-date" /><col className="ps-col-money" /><col className="ps-col-money" /><col className="ps-col-unallocated" /><col className="ps-col-coverage" /><col className="ps-col-review" /><col className="ps-col-cases" /><col className="ps-col-action" /></colgroup>
    <thead><tr><th scope="col">Source</th><th scope="col">Paid on</th><th scope="col">Total</th><th scope="col">Allocated</th><th scope="col">Unallocated</th><th scope="col">Coverage</th><th scope="col">Review status</th><th scope="col">Linked Cases</th><th scope="col">Action</th></tr></thead>
    {sources.map((source, index) => <SourceRows key={source.id} source={source} index={index} returnTo={returnTo} onOpen={onOpen} />)}
  </table></div>
}
