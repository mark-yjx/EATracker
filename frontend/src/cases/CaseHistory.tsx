import { Fragment, useEffect, useState } from 'react'
import { getCaseHistory, type HistoryEvent } from '../api/caseDetails.ts'
import Icon, { type IconName } from '../ui/Icon.tsx'
import { formatDate, formatDeadline, formatDateTimeSeconds, formatDay, formatTimeSeconds, humanLabel } from '../ui/display.tsx'
import { displayValue, fields } from './details.ts'
import { historyKind, historyTitle, type HistoryKind } from './lifecycle.ts'
import { NoteContent, safeNoteLink } from '../ui/RichNote.tsx'
import { markdownText } from './Markdown.tsx'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'
import './case-history.css'

const kindIcon: Record<HistoryKind, IconName> = { created: 'plus', details: 'file', stage: 'flow', outcome: 'comment', blocker: 'warning', resolved: 'check', other: 'history' }
const outcomeLabels: Record<string, string> = { source: 'Source', reference: 'Reference', note: 'Note' }
const dateFields = new Set(['work_start_date', 'work_end_date'])

function HistoryNote({ value, caseId, format = 'markdown' }: { value: string; caseId: number; format?: 'plain' | 'markdown' }) {
  const preview = format === 'markdown' ? markdownText(value) : value
  const [expanded, setExpanded] = useState(false)
  if (preview.length <= 160 && preview.split('\n').length <= 3) return <NoteContent value={value} caseId={caseId} format={format} />
  return <details className="history-note-expand" onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><span className="history-note-preview">{preview.slice(0, 150)}{preview.length > 150 ? '…' : ''}</span><span className="history-note-toggle">{expanded ? 'Show less' : 'Read full note'}<Icon name="chevron" size={12} /></span></summary>
    <NoteContent value={value} caseId={caseId} format={format} />
  </details>
}

/** Values read the way the case page shows them: dates in words, hours and rates with units. */
function valueText(key: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return displayValue(null, key)
  if (typeof value !== 'string') return displayValue(value, key)
  if (dateFields.has(key) && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDate(value)
  if (key === 'action_deadline') return formatDeadline(value)
  if (key === 'approved_hours') return `${value} hrs`
  if (key === 'agreed_rate') return `$${value}/hr`
  return value
}

/** Resolution events carry only the blocker ID; name the blocker from what earlier events recorded. */
function blockerTexts(events: HistoryEvent[]): Map<string, string> {
  const current = new Map<unknown, string>()
  const named = new Map<string, string>()
  for (const event of [...events].reverse()) {
    const id = event.details.blocker_id
    if (id === undefined) continue
    const text = event.changes.blocker_description?.new
    if (typeof text === 'string' && text) current.set(id, text)
    else if (current.has(id)) named.set(event.id, current.get(id)!)
  }
  return named
}

function Event({ event, technical, blockerName, caseId }: { event: HistoryEvent; technical: boolean; blockerName?: string; caseId: number }) {
  const kind = historyKind(event.event_type, event.changes)
  const title = event.event_type === 'case.blocker_review_requested' ? 'Resolution submitted for Supervisor review'
    : event.event_type === 'case.blocker_resolution_withdrawn' ? 'Resolution request withdrawn by its submitter'
    : event.event_type === 'case.blocker_reviewed' ? event.details.resolution_status === 'approved' ? 'Resolution approved by Supervisor' : 'Supervisor requested changes'
      : historyTitle(event.event_type, event.changes)
  const { stage: _stage, blocker_resolved: _resolved, blocker_description: blockerText, ...fieldChanges } = event.changes
  const outcome = kind === 'outcome' ? Object.entries(event.details).filter(([key, value]) => key in outcomeLabels && value) : []
  const rawDetails = kind === 'outcome' ? Object.entries(event.details).filter(([key]) => !(key in outcomeLabels)) : Object.entries(event.details)
  const namedValue = (key: string, value: unknown, side: 'old' | 'new') => {
    if (!technical && key === 'owner_user_id') return String(event.details[side === 'old' ? 'previous_owner_display_name' : 'new_owner_display_name'] ?? 'Former colleague')
    if (!technical && key === 'payroll_cycle_id') return String(event.details[side === 'old' ? 'previous_cycle_label' : 'new_cycle_label'] ?? 'Not selected')
    if (['action_description', 'action_completion_note', 'expected_payment_date_source'].includes(key) && typeof value === 'string') return <HistoryNote value={value} caseId={caseId} />
    return valueText(key, value)
  }
  const reconciled = event.changes.stage?.new === 'Reconciled'
  return <li className={`history-event is-${kind}${reconciled ? ' is-reconciled' : ''}`}>
    <span className="history-marker" aria-hidden="true">{reconciled ? <AnimatedCheck size={26} /> : kind === 'blocker' ? <span className="history-warning">⚠️</span> : <Icon name={kindIcon[kind]} size={13} />}</span>
    <div className="history-body">
      <div className="history-event-header">
        <strong>{title}</strong>
        <time className="history-time" dateTime={event.occurred_at} title={formatDateTimeSeconds(event.occurred_at)}>{formatTimeSeconds(event.occurred_at)}</time>
      </div>
      <div className="history-meta"><span>By</span><span>{event.actor_display_name ?? 'Unknown user'}</span></div>
      {!blockerText && blockerName && <blockquote className="history-quote is-muted"><HistoryNote value={blockerName} caseId={caseId} /></blockquote>}
      {blockerText && (blockerText.old === null || blockerText.old === undefined
        ? <blockquote className="history-quote"><HistoryNote value={String(blockerText.new ?? '')} caseId={caseId} /></blockquote>
        : <div className="change-list"><div className="change-row"><span className="change-field">Blocker</span><div className="change-values"><div className="change-before"><span className="change-value-label">Before</span><HistoryNote value={valueText('blocker_description', blockerText.old)} caseId={caseId} /></div><div className="change-after"><span className="change-value-label">After</span><HistoryNote value={valueText('blocker_description', blockerText.new)} caseId={caseId} /></div></div></div></div>)}
      {Object.keys(fieldChanges).length > 0 && <div className="change-list">{Object.entries(fieldChanges).map(([key, value]) =>
        <div className="change-row" key={key}>
          <span className="change-field">{key === 'owner_user_id' ? 'Owner' : key === 'payroll_cycle_id' ? 'Payroll cycle' : fields.find(field => field.key === key)?.label ?? humanLabel(key)}</span>
          <div className="change-values"><div className="change-before"><span className="change-value-label">Before</span>{namedValue(key, value.old, 'old')}</div><div className="change-after"><span className="change-value-label">After</span>{namedValue(key, value.new, 'new')}</div></div>
        </div>)}</div>}
      {(outcome.length > 0 || event.reason || typeof event.details.evidence_reference === 'string' && !!event.details.evidence_reference) && <dl className="history-details">
        {outcome.map(([key, value]) => <div key={key}><dt>{outcomeLabels[key]}</dt><dd>{key === 'note' ? <HistoryNote value={String(value)} caseId={caseId} /> : displayValue(value)}</dd></div>)}
        {event.reason && <div><dt>{kind === 'resolved' ? 'Resolution' : 'Reason'}</dt><dd><HistoryNote value={event.reason} caseId={caseId} format={event.details.note_format === 'plain' ? 'plain' : 'markdown'} /></dd></div>}
        {typeof event.details.evidence_reference === 'string' && event.details.evidence_reference && <div><dt>Evidence</dt><dd>{safeNoteLink(event.details.evidence_reference) ? <a href={safeNoteLink(event.details.evidence_reference)} target="_blank" rel="noopener noreferrer">{event.details.evidence_reference}</a> : event.details.evidence_reference}</dd></div>}
      </dl>}
      {technical && <dl className="history-technical">
        <div><dt>Event</dt><dd>{event.event_type}</dd></div>
        <div><dt>Record version</dt><dd>{event.case_version}</dd></div>
        <div><dt>Recorded at (raw timestamp)</dt><dd>{event.occurred_at}</dd></div>
        {rawDetails.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{displayValue(value)}</dd></div>)}
        <div><dt>Event ID</dt><dd>{event.id}</dd></div>
      </dl>}
    </div>
  </li>
}

export default function CaseHistory({ id, version, message, limit, stage }: {
  id: number; version: number; message: (error: unknown) => string
  /** Show only the newest changes, with a way to see them all (the case page's side column). */
  limit?: number
  /** A stage review shows its saved confirmations and the request/cycle entries belonging to it. */
  stage?: string
}) {
  const [all, setAll] = useState(false)
  const [events, setEvents] = useState<HistoryEvent[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [technical, setTechnical] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    setEvents(null)
    setError('')
    getCaseHistory(id, controller.signal).then(events => {
      if (!controller.signal.aborted) setEvents(events)
    }).catch(error => {
      if (!controller.signal.aborted) setError(message(error))
    })
    return () => controller.abort()
  }, [id, version, attempt, message])
  // Events arrive newest first; keep that order and start a group at each new day.
  const names = blockerTexts(events ?? [])
  const days: { day: string; items: HistoryEvent[] }[] = []
  const matching = (events ?? []).filter(event => !stage || event.changes.stage?.new === stage
    || stage === 'Requested' && (event.event_type === 'case.created' || Object.keys(event.changes).some(key => fields.some(field => field.key === key)))
    || stage === 'Approved' && event.event_type === 'case.payroll_cycle_selected')
  const shown = limit && !all ? matching.slice(0, limit) : matching
  for (const event of shown) {
    const day = formatDay(event.occurred_at)
    if (days.at(-1)?.day === day) days.at(-1)!.items.push(event)
    else days.push({ day, items: [event] })
  }
  return <section id={stage ? 'case-stage-history' : 'case-history'} className="surface padded history-surface case-audit" aria-label={stage ? 'Saved stage entries' : 'Update history'}>
    <div className="card-title"><div>{stage ? <h3>History</h3> : <h2>Update history</h2>}{events && <p><strong>{matching.length}</strong> {matching.length === 1 ? 'change' : 'changes'}<span className="history-order">Newest first</span></p>}</div>
      {!!matching.length && <button className="button subtle history-toggle" type="button" aria-pressed={technical} onClick={() => setTechnical(on => !on)}><Icon name="info" size={15} />Technical details</button>}</div>
    {error ? <div role="alert" className="case-feedback"><p>{error}</p><button className="button" onClick={() => setAttempt(n => n + 1)}>Retry history</button></div>
      : events === null ? <p role="status" className="loading-line"><span className="mini-spinner" />Loading history…</p>
      : matching.length === 0 ? <div className="empty-state"><Icon name="history" size={28} /><p>{stage ? 'No saved entries for this stage.' : 'No history recorded.'}</p></div>
      : days.map(group => <Fragment key={group.day}>
        <h3 className="history-day">{group.day}</h3>
        <ol className="case-history">{group.items.map(event => <Event caseId={id} key={event.id} event={event} technical={technical} blockerName={names.get(event.id)} />)}</ol>
      </Fragment>)}
    {!!limit && !!events && matching.length > limit && <button className="button subtle history-more" type="button" aria-expanded={all} onClick={() => setAll(value => !value)}>{all ? `Show the latest ${limit}` : `See all ${matching.length} changes`}</button>}
  </section>
}
