import { useId, useState } from 'react'
import type { PaymentOption } from '../api/reconciliation.ts'
import { formatDate } from '../dateTime.ts'
import { reconciliationMoney, type Money } from './view.ts'
import './workflow.css'

const BASIS: Record<string, string> = { above_ea_supplement: 'Above EA', total_pay: 'Total pay', base_ea: 'Base EA', unknown: 'Not stated' }
const RELATION: Record<NonNullable<PaymentOption['relation']>, string> = {
  allocated: 'Already allocated to this Case',
  identifier: 'Payment ID matches this Case',
  reference: 'Only the SOW reference matches',
  none: 'Nothing links it to this Case',
}
const relationOf = (option: PaymentOption) => option.relation ?? 'none'
const money = (value?: Money | null, unknown = 'Unknown') => value ? reconciliationMoney(value) : unknown
const source = (option: PaymentOption) => option.source_name ? `${option.source_name}${option.row ? ` · ${option.row}` : ''}` : option.label

function Facts({ option }: { option: PaymentOption }) {
  const later = relationOf(option) === 'none' ? 'Shown after choosing' : 'Unknown'
  return <dl className="payment-choice-facts">
    <div><dt>Payment amount</dt><dd>{money(option.amount)}</dd></div>
    <div><dt>Paid on</dt><dd>{option.payment_date ? formatDate(option.payment_date) : 'Not stated'}</dd></div>
    <div><dt>Amount basis</dt><dd>{option.amount_basis ? BASIS[option.amount_basis] ?? option.amount_basis.replace(/_/g, ' ') : 'Not stated'}</dd></div>
    <div><dt>Already allocated</dt><dd>{money(option.allocated, later)}</dd></div>
    <div><dt>Available</dt><dd>{option.usable === false ? 'Not usable yet' : money(option.available, later)}</dd></div>
  </dl>
}

/** Why this payment relates to the Case, and what still has to be checked. Money equality is never a reason. */
function Evidence({ option, caseId }: { option: PaymentOption; caseId: number }) {
  const issues = option.issues ?? []
  return <>
    {!!option.reasons?.length && <ul className="payment-choice-reasons" aria-label="Why this payment">{option.reasons.map(reason => <li key={reason}><span aria-hidden="true" className="payment-choice-tick">✓</span>{reason} matches</li>)}</ul>}
    {relationOf(option) === 'none' && <p className="journey-payment-alert">No Payment ID or SOW reference links this payment to Case #{caseId}. Explain the link in the allocation below.</p>}
    {issues.length > 0 && <div className="journey-payment-alert"><p>Check before allocating:</p><ul>{issues.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}
  </>
}

function OptionRow({ option, name, locked, onSelect }: { option: PaymentOption; name: string; locked: boolean; onSelect: (id: string) => void }) {
  const issues = option.issues?.length ?? 0
  return <label className="payment-choice-option">
    <input type="radio" name={name} value={option.payment_id} checked={false} disabled={locked} onChange={() => onSelect(option.payment_id)} />
    <span>
      <span className="payment-choice-option-title">{source(option)}</span>
      <span className="payment-choice-option-meta">{money(option.amount)} · paid {option.payment_date ? formatDate(option.payment_date) : 'date not stated'}{option.available ? ` · ${money(option.available)} available` : ''}</span>
      <span className="payment-choice-option-why">{RELATION[relationOf(option)]}{issues ? ` · ${issues} ${issues === 1 ? 'check' : 'checks'} needed` : ''}</span>
    </span>
  </label>
}

function OtherPayments({ options, locked, onSelect }: { options: PaymentOption[]; locked: boolean; onSelect: (id: string) => void }) {
  const name = useId()
  const [query, setQuery] = useState('')
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const matches = options.filter(option => terms.every(term => `${source(option)} ${option.amount?.amount ?? ''}`.toLocaleLowerCase().includes(term)))
  const shown = matches.slice(0, 8)
  return <details className="payment-choice-other"><summary>Find another payment</summary>
    <p className="payment-choice-hint">These team payments have no Payment ID or SOW link to this Case. Using one needs an explanation in the allocation.</p>
    <label className="payment-choice-search">Search payments<input type="search" value={query} placeholder="Source, row or amount" onChange={event => setQuery(event.target.value)} /></label>
    <p className="payment-choice-hint" role="status">{matches.length > shown.length ? `Showing ${shown.length} of ${matches.length}. Refine the search.` : `${matches.length} ${matches.length === 1 ? 'payment' : 'payments'}`}</p>
    <fieldset className="payment-choice-list"><legend className="sr-only">Other team payments</legend>{shown.map(option => <OptionRow key={option.payment_id} option={option} name={name} locked={locked} onSelect={onSelect} />)}</fieldset>
  </details>
}

/**
 * The payment for this Case, organised by evidence instead of a team-wide list.
 * Choosing only opens the check form below; nothing is saved or allocated here.
 */
export default function PaymentChoice({ options, selected, caseId, locked = false, onSelect, onRefresh, onFollowUp }: {
  options: PaymentOption[]; selected?: PaymentOption; caseId: number; locked?: boolean
  onSelect: (paymentId: string) => void; onRefresh: () => void; onFollowUp?: () => void
}) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  if (selected) {
    const relation = relationOf(selected)
    return <section className={`payment-choice is-selected${expanded ? ' is-expanded' : ''}`} aria-labelledby={`${id}-title`}>
      <div className="payment-choice-head">
        <h3 id={`${id}-title`}>{relation === 'allocated' ? 'Payment allocated to this Case' : relation === 'identifier' && selected.reliable ? 'Related payment' : 'Selected payment'}</h3>
        {options.length > 1 && <button type="button" className="link" disabled={locked} onClick={() => onSelect('')}>Choose another payment</button>}
      </div>
      <p className="payment-choice-source">{source(selected)}</p>
      {/* Phones: one line with the amount, date, balance and match; the full facts open on request. */}
      <p className="payment-choice-summary"><span>{money(selected.amount)} · paid {selected.payment_date ? formatDate(selected.payment_date) : 'date not stated'}{selected.available ? ` · ${money(selected.available)} available` : ''}</span><span>{selected.reasons?.[0] ? <><span aria-hidden="true" className="payment-choice-tick">✓</span>{selected.reasons[0]} matches</> : RELATION[relation]}</span><button type="button" className="link" aria-expanded={expanded} aria-controls={`${id}-facts`} onClick={() => setExpanded(value => !value)}>{expanded ? 'Hide details' : 'Payment details'}</button></p>
      <div id={`${id}-facts`} className="payment-choice-details"><Facts option={selected} /></div>
      <Evidence option={selected} caseId={caseId} />
    </section>
  }
  const related = options.filter(option => relationOf(option) !== 'none')
  const others = options.filter(option => relationOf(option) === 'none')
  return <section className="payment-choice" aria-labelledby={`${id}-title`}>
    {related.length > 0 ? <fieldset className="payment-choice-list">
      <legend id={`${id}-title`}>Choose the payment for this Case</legend>
      <p className="payment-choice-hint">{related.length === 1 ? 'One payment relates to this Case, but it needs checking before use.' : `${related.length} payments relate to this Case. Compare them; none is chosen for you.`}</p>
      {related.map(option => <OptionRow key={option.payment_id} option={option} name={id} locked={locked} onSelect={onSelect} />)}
    </fieldset> : <div className="payment-choice-empty">
      <h3 id={`${id}-title`}>No payment is linked to this Case yet</h3>
      <p>Payroll evidence that states this Case’s Payment ID will appear here.</p>
      <div className="inline-actions">
        <a className="button" href="/?view=imports&source=payments" target="_blank" rel="noopener noreferrer">Add payment evidence</a>
        <button type="button" className="button" disabled={locked} onClick={onRefresh}>Check for new evidence</button>
        {onFollowUp && <button type="button" className="button" disabled={locked} onClick={onFollowUp}>Record a follow-up</button>}
      </div>
    </div>}
    {others.length > 0 && <OtherPayments options={others} locked={locked} onSelect={onSelect} />}
  </section>
}
