import { useEffect, useMemo, useRef, useState } from 'react'
import { completeCases, loadBatchOverview, reconcilePayments, type BatchOverview, type BatchPayment, type BatchStatus } from '../api/paymentBatch.ts'
import { formatMoney, subtractDecimal } from '../money.ts'
import { formatDate } from '../dateTime.ts'
import { usePageTitle } from '../pageTitle.ts'
import Icon from '../ui/Icon.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'
import { useReviewScope } from './useReconciliation.ts'
import '../cases/workspace.css'
import './batch.css'

type GroupKey = 'investigate' | 'ready' | 'matched' | 'reconciled' | 'unpaid'
const GROUPS: { key: Exclude<GroupKey, 'unpaid'>; label: string; statuses: BatchStatus[] }[] = [
  { key: 'investigate', label: 'To investigate', statuses: ['unmatched', 'needs_review', 'source_issue', 'difference'] },
  { key: 'ready', label: 'Ready to match', statuses: ['ready', 'unverified'] },
  { key: 'matched', label: 'Matched', statuses: ['matched'] },
  { key: 'reconciled', label: 'Reconciled', statuses: ['reconciled'] },
]
const STATUS: Record<BatchStatus, { label: string; tone: 'danger' | 'warning' | 'info' | 'success' }> = {
  unmatched: { label: 'No Case found', tone: 'danger' },
  needs_review: { label: 'Needs review', tone: 'danger' },
  source_issue: { label: 'File problem', tone: 'danger' },
  difference: { label: 'Amount differs', tone: 'warning' },
  ready: { label: 'Ready to match', tone: 'info' },
  unverified: { label: 'Not compared', tone: 'info' },
  matched: { label: 'Matched', tone: 'success' },
  reconciled: { label: 'Reconciled', tone: 'success' },
}
const PAGE = 50
const BATCH_LIMIT = 500
const dollars = (value: string | null | undefined, signed = false) => value == null ? '—' : formatMoney(value, { signed }) ?? '—'
const sumAmounts = (values: (string | null)[]) => values.reduce<string>((total, value) => {
  if (value === null) return total
  return subtractDecimal(total, value.startsWith('-') ? value.slice(1) : `-${value}`) ?? total
}, '0.00')
const sum = (overview: BatchOverview, statuses: BatchStatus[]) => sumAmounts(statuses.map(status => overview.summary[status].amount))
const count = (overview: BatchOverview, statuses: BatchStatus[]) => statuses.reduce((total, status) => total + overview.summary[status].count, 0)
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : 'Reconciliation could not be loaded.'
const paymentHref = (id: string) => `/?${new URLSearchParams({ view: 'workspace', queue: 'sources', source_view: 'all', payment_id: id })}`
const caseHref = (id: number) => `/cases/${id}#case-payment-review`

type Pending = { kind: 'match'; ids: string[]; amount: string; warned: number; warnings: string[] } | { kind: 'complete'; ids: number[] }
type Outcome = { tone: 'success' | 'warning'; title: string; skipped: { label: string; message: string }[] }

/** Every payment against every Case, exceptions first; routine matches and completions are confirmed in one step. */
export default function BatchReconciliation() {
  const scope = useReviewScope()
  return <ScopedBatchReconciliation key={scope} />
}

function ScopedBatchReconciliation() {
  usePageTitle('Reconcile payments')
  const [overview, setOverview] = useState<BatchOverview | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [loadedAttempt, setLoadedAttempt] = useState(-1)
  const [group, setGroup] = useState<GroupKey>(() => {
    const requested = new URLSearchParams(window.location.search).get('show')
    return (['investigate', 'ready', 'matched', 'reconciled', 'unpaid'] as GroupKey[]).find(key => key === requested) ?? 'investigate'
  })
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const operation = useRef('')

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    loadBatchOverview(controller.signal).then(value => { if (!controller.signal.aborted) { setOverview(value); setLoadedAttempt(attempt) } })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)) })
    return () => controller.abort()
  }, [attempt])
  const choose = (key: GroupKey) => {
    setGroup(key); setShown(PAGE)
    const url = new URL(window.location.href); url.searchParams.set('show', key); window.history.replaceState(null, '', url)
  }

  const needle = query.trim().toLowerCase()
  const rows = useMemo(() => {
    if (!overview || group === 'unpaid') return []
    const statuses = GROUPS.find(item => item.key === group)!.statuses
    return overview.payments.filter(row => statuses.includes(row.status) && (!needle || [row.source_name, row.row, ...Object.values(row.references), ...row.cases.flatMap(item => [item.subject, item.payment_id, `#${item.case_id}`]), ...row.reasons, row.duplicate_warning].some(text => text?.toLowerCase().includes(needle))))
  }, [overview, group, needle])
  const unpaid = useMemo(() => !overview || group !== 'unpaid' ? [] : overview.cases_without_payment.filter(item => !needle || [item.subject, item.payment_id, `#${item.case_id}`].some(text => text.toLowerCase().includes(needle))), [overview, group, needle])

  const readyRows = rows.filter(row => row.status === 'ready' || row.status === 'unverified').slice(0, BATCH_LIMIT)
  function openMatchConfirmation() {
    const warnings = readyRows.flatMap(row => row.duplicate_warning ? [row.duplicate_warning] : [])
    setPending({
      kind: 'match', ids: readyRows.map(row => row.payment_id),
      amount: sumAmounts(readyRows.map(row => row.amount)),
      warned: warnings.length, warnings: [...new Set(warnings)],
    })
  }
  const completable = [...new Map(rows.filter(row => row.status === 'matched').flatMap(row => row.cases).filter(item => ['Payroll Processing', 'Paid'].includes(item.stage) && !item.archived).map(item => [item.case_id, item])).values()].slice(0, BATCH_LIMIT)
  const updating = loadedAttempt !== attempt

  async function run() {
    if (!pending || busy || updating || error) return
    operation.current ||= crypto.randomUUID()
    setBusy(true); setActionError('')
    try {
      if (pending.kind === 'match') {
        const result = await reconcilePayments(operation.current, pending.ids)
        const label = new Map(overview?.payments.map(row => [row.payment_id, `${row.source_name} · ${row.row}`]))
        const caseLabels = new Map(overview?.payments.flatMap(row => row.cases).map(item => [item.case_id, `#${item.case_id} ${item.subject}`]))
        const completed = new Set([...result.already_reconciled, ...result.completion.results.filter(item => item.outcome === 'reconciled').map(item => item.case_id)])
        const attemptedCases = new Set([...completed, ...result.completion.results.map(item => item.case_id)])
        const skipped = [
          ...result.matching.results.filter(item => item.outcome !== 'compared' && !(item.retained && item.case_id && attemptedCases.has(item.case_id))).map(item => ({ label: label.get(item.payment_id) ?? 'Payment', message: item.message })),
          ...result.completion.results.filter(item => item.outcome !== 'reconciled').map(item => ({ label: caseLabels.get(item.case_id) ?? `#${item.case_id}`, message: item.message })),
        ]
        setOutcome({ tone: skipped.length ? 'warning' : 'success', title: `${result.matching.allocated} ${result.matching.allocated === 1 ? 'payment' : 'payments'} compared · ${completed.size} ${completed.size === 1 ? 'Case' : 'Cases'} reconciled`, skipped })
        choose('investigate')
      } else {
        const result = await completeCases(operation.current, pending.ids)
        const label = new Map(completable.map(item => [item.case_id, `#${item.case_id} ${item.subject}`]))
        setOutcome({ tone: result.skipped ? 'warning' : 'success', title: `${result.reconciled} ${result.reconciled === 1 ? 'Case' : 'Cases'} reconciled${result.skipped ? ` · ${result.skipped} not completed` : ''}`, skipped: result.results.filter(item => item.outcome !== 'reconciled').map(item => ({ label: label.get(item.case_id) ?? `#${item.case_id}`, message: item.message })) })
        if (!result.skipped) choose('reconciled')
      }
      operation.current = ''; setPending(null); setAttempt(n => n + 1)
    } catch (cause) {
      // The same operation identity is kept, so trying again never repeats an item that was already saved.
      setActionError(`${errorText(cause)} Nothing is repeated if you try again.`)
    } finally { setBusy(false) }
  }
  const closeDialog = () => { if (!busy) { setPending(null); setActionError(''); operation.current = '' } }

  const tiles = overview && <div className="batch-tiles" role="group" aria-label="Reconciliation summary">
    {GROUPS.map(item => <button key={item.key} type="button" className={`batch-tile${item.key === 'investigate' && count(overview, item.statuses) ? ' is-alert' : ''}`} aria-pressed={group === item.key} onClick={() => choose(item.key)}>
      <span className="batch-tile-label">{item.label}</span>
      <strong>{count(overview, item.statuses)}</strong>
      <span className="batch-tile-amount">{dollars(sum(overview, item.statuses))}</span>
    </button>)}
    <button type="button" className={`batch-tile${overview.cases_without_payment.some(item => item.late) ? ' is-alert' : ''}`} aria-pressed={group === 'unpaid'} onClick={() => choose('unpaid')}>
      <span className="batch-tile-label">No payment yet</span>
      <strong>{overview.cases_without_payment.length}</strong>
      <span className="batch-tile-amount">{dollars(overview.cases_without_payment_expected)} expected</span>
    </button>
  </div>

  return <div className="page live-workspace batch-page">
    <header className="workspace-heading">
      <div className="workspace-title"><span className="workspace-eyebrow">Operations</span>
        <div className="batch-title"><h1>Reconcile payments</h1><HelpPopover title="How payments are matched"><p>A payment is matched only by the Payment ID or payment reference written in the payment file. Equal amounts, names or dates never match a payment on their own.</p><p>Payments that identify one approved Case can be compared together. Exact matches with complete payment evidence finish automatically. Differences and incomplete evidence remain available for investigation.</p></HelpPopover></div>
        <p className="subtle">Compare recorded actual payments with calculated Case amounts, then investigate the differences. To compare multiple source files directly, <a href="/?view=imports&source=compare">compare files</a>.</p>
      </div>
      <div className="heading-actions"><button className="button icon-button" aria-label="Refresh reconciliation" title="Refresh" onClick={() => setAttempt(n => n + 1)}><Icon name="refresh" size={16} /></button><a className="button primary" href="/?view=imports&source=payments"><Icon name="upload" size={16} />Upload payments</a></div>
    </header>
    {error && <p className="case-feedback" role="alert">{error} <button type="button" className="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></p>}
    {!overview && !error && <p role="status" className="batch-loading">Loading payments…</p>}
    {outcome && <div className={`batch-outcome is-${outcome.tone}`} role="status">
      {outcome.tone === 'success' ? <AnimatedCheck size={28} animate /> : <Icon name="warning" size={22} />}
      <div><strong>{outcome.title}</strong>{outcome.skipped.length > 0 && <ul>{outcome.skipped.slice(0, 8).map((item, index) => <li key={index}><b>{item.label}</b> — {item.message}</li>)}</ul>}{outcome.skipped.length > 8 && <details><summary>Show all {outcome.skipped.length - 8} remaining results</summary><ul>{outcome.skipped.slice(8).map((item, index) => <li key={index}><b>{item.label}</b> — {item.message}</li>)}</ul></details>}</div>
      <button type="button" className="icon-button" aria-label="Dismiss result" onClick={() => setOutcome(null)}><Icon name="close" size={16} /></button>
    </div>}
    {overview && updating && !error && <p role="status">Refreshing payments… The last loaded results remain below.</p>}
    {tiles}
    {overview && <>
      <div className="batch-toolbar">
        <label className="batch-search"><Icon name="search" size={16} /><input type="search" aria-label="Search payments and cases" placeholder="Search payment, reference or case" value={query} onChange={event => { setQuery(event.target.value); setShown(PAGE) }} /></label>
        {group === 'ready' && readyRows.length > 0 && <button type="button" className="button primary" disabled={busy || updating || !!error} onClick={openMatchConfirmation}><Icon name="compare" size={16} />Reconcile {readyRows.length} {readyRows.length === 1 ? 'payment' : 'payments'}</button>}
        {group === 'matched' && completable.length > 0 && <button type="button" className="button primary" disabled={busy || updating || !!error} onClick={() => setPending({ kind: 'complete', ids: completable.map(item => item.case_id) })}><Icon name="check" size={16} />Complete {completable.length} {completable.length === 1 ? 'Case' : 'Cases'}</button>}
      </div>
      {rows.length > BATCH_LIMIT && <p className="batch-secondary">Batch actions process up to {BATCH_LIMIT} payments at a time from the current search.</p>}
      {group === 'unpaid'
        ? unpaid.length === 0 ? <Empty text={needle ? 'No Case matches this search.' : 'Every Case with Payroll has a payment.'} />
          : <div className="batch-table-wrap"><table className="batch-table"><caption className="sr-only">Cases with Payroll that have no payment yet</caption>
            <thead><tr><th scope="col">Case</th><th scope="col">Stage</th><th scope="col" className="is-number">Expected</th><th scope="col">Expected date</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
            <tbody>{unpaid.slice(0, shown).map(item => <tr key={item.case_id}>
              <td className="is-case"><a className="batch-primary" href={caseHref(item.case_id)}>{item.subject}</a><span className="batch-secondary">#{item.case_id}</span></td>
              <td data-label="Stage">{item.stage}</td>
              <td className="is-number" data-label="Expected">{dollars(item.expected)}</td>
              <td data-label="Expected date">{item.expected_payment_date ? formatDate(item.expected_payment_date) : 'Not recorded'}</td>
              <td>{item.late ? <span className="badge danger"><span className="badge-dot" />{item.days_since_expected} days late</span> : item.expected_payment_date ? <span className="badge info"><span className="badge-dot" />Waiting</span> : <span className="badge warning"><span className="badge-dot" />No expected date</span>}{item.ps_code_missing && <span className="batch-reason">PS code missing</span>}</td>
              <td className="is-action"><a className="button" href={caseHref(item.case_id)}>Open case</a></td>
            </tr>)}</tbody></table></div>
        : rows.length === 0 ? <Empty text={needle ? 'No payment matches this search.' : group === 'investigate' ? 'Nothing to investigate.' : 'No payments here.'} good={group === 'investigate' && !needle} />
          : <div className="batch-table-wrap"><table className="batch-table"><caption className="sr-only">{GROUPS.find(item => item.key === group)!.label}</caption>
            <thead><tr><th scope="col">Payment</th><th scope="col" className="is-number">Paid</th><th scope="col">Case</th><th scope="col" className="is-number">Expected</th><th scope="col" className="is-number">Difference</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Action</span></th></tr></thead>
            <tbody>{rows.slice(0, shown).map(row => <Row key={row.payment_id} row={row} />)}</tbody></table></div>}
      {(group === 'unpaid' ? unpaid.length : rows.length) > shown && <button type="button" className="button batch-more" onClick={() => setShown(value => value + PAGE)}>Show {Math.min(PAGE, (group === 'unpaid' ? unpaid.length : rows.length) - shown)} more</button>}
    </>}
    <ResponsiveDialog open={!!pending} title={pending?.kind === 'match' ? 'Reconcile payments' : 'Complete reconciliation'} onClose={closeDialog}
      footer={<div className="batch-dialog-actions"><button type="button" className="button" disabled={busy} onClick={closeDialog}>Cancel</button><button type="button" className="button primary" disabled={busy || updating || !!error} onClick={() => void run()}>{busy ? 'Working…' : pending?.kind === 'match' ? `Reconcile ${pending.ids.length}` : `Complete ${pending?.ids.length ?? 0}`}</button></div>}>
      {pending?.kind === 'match' && <p><strong>{pending.ids.length} {pending.ids.length === 1 ? 'payment' : 'payments'} · {dollars(pending.amount)}</strong> will be linked to their identified Cases and compared. Cases with complete final-payment evidence and no unresolved blockers will be recorded as paid and reconciled automatically. Every unreviewed amount difference remains flagged; incomplete evidence stays open with an explanation. Previously accepted differences retain their recorded review and history.</p>}
      {pending?.kind === 'match' && pending.warned > 0 && <div role="note" aria-label="Possible repeated payments">
        <strong>{pending.warned} selected {pending.warned === 1 ? 'payment needs' : 'payments need'} a duplicate check.</strong>
        <ul>{pending.warnings.map(message => <li key={message}>{message}</li>)}</ul>
      </div>}
      {pending?.kind === 'complete' && <p><strong>{pending.ids.length} {pending.ids.length === 1 ? 'Case' : 'Cases'}</strong> with a matching final payment and no open exception will be recorded as paid and reconciled. Each Case keeps its own history entry.</p>}
      {actionError && <p role="alert" className="case-feedback">{actionError}</p>}
    </ResponsiveDialog>
  </div>
}

function Empty({ text, good = false }: { text: string; good?: boolean }) {
  return <p className={`batch-empty${good ? ' is-good' : ''}`} role="status">{good && <Icon name="check" size={18} />}{text}</p>
}

function Row({ row }: { row: BatchPayment }) {
  const status = STATUS[row.status]
  const first = row.cases[0]
  const references = [row.references.internal_payment_id, row.references.payment_reference, row.references.recipient_zid, row.references.ps_code, row.references.chartfield].filter(Boolean).join(' · ')
  const toCase = first && ['difference', 'matched', 'reconciled'].includes(row.status)
  return <tr>
    <td className="is-payment"><span className="batch-primary">{row.row}</span><span className="batch-secondary">{[row.source_name, row.paid_on ? formatDate(row.paid_on) : null, references].filter(Boolean).join(' · ')}</span></td>
    <td className="is-number" data-label="Paid">{dollars(row.amount)}</td>
    <td className="is-case">{row.cases.length === 0 ? <span className="batch-none">—</span> : row.cases.map(item => <span key={item.case_id} className="batch-case"><a className="batch-primary" href={caseHref(item.case_id)}>{item.subject}</a><span className="batch-secondary">#{item.case_id} · {item.stage}{item.archived ? ' · Archived' : ''}</span></span>)}</td>
    <td className="is-number" data-label="Expected">{row.cases.length === 1 ? dollars(first.expected) : '—'}</td>
    <td data-label="Difference" className={`is-number${first?.difference && Number(first.difference) !== 0 ? ' is-different' : ''}`}>{row.cases.length === 1 && first.difference != null ? Number(first.difference) === 0 ? <span className="batch-equal"><Icon name="check" size={14} />Equal</span> : dollars(first.difference, true) : '—'}</td>
    <td><span className={`badge ${status.tone}`}><span className="badge-dot" />{status.label}</span>{row.duplicate_warning && <span className="batch-reason"><strong>Possible repeated payment.</strong> {row.duplicate_warning}</span>}{row.reasons.map((reason, index) => <span key={index} className="batch-reason">{reason}</span>)}</td>
    <td className="is-action">{toCase ? <a className="button" href={caseHref(first.case_id)}>Open case</a> : <a className="button" href={paymentHref(row.payment_id)}>Review payment</a>}</td>
  </tr>
}
