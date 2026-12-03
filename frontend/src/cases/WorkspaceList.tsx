import { reconciliationMoney } from '../reconciliation/view.ts'
import { useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react'
import { PAGE_SIZE, loadList, type ListRow, type ListSort, type ListView } from '../api/workspaceList.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import Icon from '../ui/Icon.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import ScrollText from '../ui/ScrollText.tsx'
import { markdownText } from './Markdown.tsx'
import WorkspaceTabs from './WorkspaceTabs.tsx'
import { businessTodayLabel, DUE_TIME_ZONE, formatDeadline, viewerTimeZone } from '../dateTime.ts'
import CaseReview from './CaseReview.tsx'
import { lifecycleStages } from './lifecycle.ts'
import { caseDetailPath } from './routes.ts'
import { shortCaseLabel } from './presentation.ts'
import {
  SORTS, differenceView, dueView, emptyView, hasViewInAddress, initials, loadSavedView, orderedReasons, pageLabel, parseView,
  reasonAction, reasonChips, reasonMeta, saveView, suggestedFollowUp, viewSearch,
} from './workspaceList.ts'
import './workspace-list.css'

type Loaded = Awaited<ReturnType<typeof loadList>>

/** Keep the warning visible at a glance; time-sensitive work keeps its clock. */
const SevIcon = ({ severity }: { severity: string }) => <span className={`wl-sev-icon sev-${severity}`} aria-hidden="true">
  {severity === 'time' ? <Icon name="clock" size={17} /> : <span className="wl-warning-emoji">⚠️</span>}
</span>

function initialView(userId: string): ListView {
  if (hasViewInAddress(window.location.search)) return parseView(window.location.search)
  return loadSavedView(userId) ?? emptyView
}

const sydneyToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())

/** The workspace's one list: every matching Case, attention reasons in the row, agreed order. */
export default function WorkspaceList({ revision }: { revision: number }) {
  const userId = useOptionalAuth()?.identity?.user.id ?? 'anonymous'
  const [view, setView] = useState<ListView>(() => initialView(userId))
  const [query, setQuery] = useState(view.q)
  const [data, setData] = useState<Loaded | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)
  const [settledRequest, setSettledRequest] = useState<string | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filterBox = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  // A new search is not applied until the debounce finishes. Paging the old
  // result during that interval would be overwritten by the search's page reset.
  // A changed query/view is pending before the fetch effect gets a chance to
  // set loading. Old results must not enable paging during that render.
  const requestKey = JSON.stringify([view, revision, attempt])
  const updating = loading || query !== view.q || settledRequest !== requestKey

  const update = (patch: Partial<ListView>) => setView(previous => ({ ...previous, page: 1, ...patch }))

  // Require a modifier so dictated punctuation cannot trigger navigation.
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (event.key === '/' && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !(event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable=true], dialog, [role=dialog]'))) {
        event.preventDefault(); search.current?.focus()
      }
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [])
  // Escape or a click outside closes the filters; Escape returns focus to the button that opened them.
  useEffect(() => {
    if (!filtersOpen) return
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault(); setFiltersOpen(false)
      filterBox.current?.querySelector<HTMLButtonElement>('.wl-filters')?.focus()
    }
    const outside = (event: Event) => { if (event.target instanceof Node && !filterBox.current?.contains(event.target)) setFiltersOpen(false) }
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', outside)
    return () => { document.removeEventListener('keydown', escape); document.removeEventListener('pointerdown', outside) }
  }, [filtersOpen])
  useEffect(() => {
    if (query === view.q) return
    const timer = setTimeout(() => update({ q: query }), 250)
    return () => clearTimeout(timer)
  }, [query, view.q])
  // The address carries the view; Back and shared links restore it.
  useEffect(() => {
    saveView(userId, view)
    const next = viewSearch(view)
    if (window.location.pathname === '/' && window.location.search !== next) window.history.replaceState(window.history.state, '', `/${next}${window.location.hash}`)
  }, [userId, view])
  useEffect(() => { const timer = setInterval(() => setAttempt(n => n + 1), 60_000); return () => clearInterval(timer) }, [])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError('')
    loadList(view, controller.signal).then(result => {
      if (controller.signal.aborted) return
      if (view.page > 1 && (view.page - 1) * PAGE_SIZE >= result.page.total) { setView(previous => ({ ...previous, page: 1 })); return }
      setData(result); setSettledRequest(requestKey); setLoading(false)
      setOpen(previous => previous !== null && result.page.items.some(item => item.case_id === previous) ? previous : null)
    }).catch(cause => {
      if (!controller.signal.aborted) { setError(cause instanceof Error ? cause.message : 'Payment cases could not be loaded.'); setSettledRequest(requestKey); setLoading(false) }
    })
    return () => controller.abort()
  }, [view, revision, attempt, requestKey])

  const page = data?.page
  const today = page?.evaluated_on ?? sydneyToday()
  const filtered = !!(view.q || view.stage || view.owner || view.reason || view.show !== 'attention' || view.cycle || view.activeOnly || view.actionStatus || view.age)
  const reset = () => { setQuery(''); setView(previous => ({ ...emptyView, sort: previous.sort })) }
  const close = (id: number) => { setOpen(null); document.getElementById(`case-toggle-${id}`)?.focus() }
  const stageCounts = page?.stage_counts ?? data?.summary?.stage_counts ?? {}

  const activeFilters = [view.stage, view.owner, view.reason].filter(Boolean).length + [view.cycle, view.activeOnly, view.actionStatus, view.age].filter(Boolean).length
  const ownerName = data?.owners.find(owner => owner.user_id === view.owner)?.display_name ?? 'Former colleague'
  const rowsFound = page?.total ?? 0
  const mine = userId !== 'anonymous' && view.owner === userId
  const quickReasons = page ? reasonChips(page.counts) : []

  return <section className="workspace-list needs-attention" aria-label="Payment cases" aria-busy={updating}>
    <WorkspaceTabs active={view.show === 'all' && !view.reason ? 'all' : 'attention'} counts={{ attention: page?.needs_attention ?? null, all: page?.matching_cases ?? null }}
      onShow={show => update({ show, reason: '' })} />
    {(quickReasons.length > 0 || !!page?.unknown_payroll) && <div className="wl-attention-summary" role="group" aria-label="Why Cases need attention">
      <span className="wl-summary-label">Quick filters<HelpPopover title="About attention counts">Needs attention counts each Case once. A Case can have several reasons, so the reason counts can overlap. Payroll not configured is a separate setup status.</HelpPopover></span>
      {!!page?.delayed_payments && <button type="button" className="wl-summary-filter sev-time" aria-pressed={view.reason === 'confirmed_delay'} onClick={() => update({ reason: view.reason === 'confirmed_delay' ? '' : 'confirmed_delay', show: 'attention' })}>
        <SevIcon severity="time" /><span>Delayed payments</span><strong>{page.delayed_payments}</strong></button>}
      {quickReasons.map(reason => <button type="button" key={reason.code} className={`wl-summary-filter sev-${reason.severity}`} aria-pressed={view.reason === reason.code}
        onClick={() => update(view.reason === reason.code ? { reason: '' } : { reason: reason.code, show: 'attention' })}>
        <SevIcon severity={reason.severity} /><span>{reason.label}</span><strong>{reason.count}</strong></button>)}
      {!!page?.unknown_payroll && <span className="wl-setup-status"><Icon name="calendar" size={15} /><span>Payroll not configured</span><strong>{page.unknown_payroll}</strong></span>}
      {!!page?.past_expected_unconfigured && <span className="wl-setup-status"><Icon name="clock" size={15} /><span>Past expected payment date · delay threshold not set</span><strong>{page.past_expected_unconfigured}</strong>
        <HelpPopover title="Delay threshold">Cases are marked Delayed only after an administrator sets the number of days in Settings &amp; Policies. Until then these Cases stay under Payment follow-up.</HelpPopover></span>}
    </div>}
    {page?.bottlenecks && page.bottlenecks.some(entry => entry.count > 0) && <StageWaits entries={page.bottlenecks} selected={view.stage}
      onSelect={stage => update({ stage: view.stage === stage ? '' : stage, sort: view.stage === stage ? view.sort : 'stage_age' })} />}
    <div className="wl-toolbar">
      <label className="wl-search"><Icon name="search" size={16} /><span className="sr-only">Search cases</span><input ref={search} type="search" maxLength={100} value={query} onChange={event => setQuery(event.target.value)} placeholder="Search cases or people" aria-label="Search cases" aria-keyshortcuts="Control+/" /><kbd aria-hidden="true">Ctrl+/</kbd></label>
      <button type="button" className="button wl-mine" aria-pressed={mine} disabled={userId === 'anonymous'} onClick={() => update({ owner: mine ? '' : userId })}><Icon name="person" size={16} />My cases</button>
      <div className="wl-filters-wrap" ref={filterBox}>
        <button type="button" className="button wl-filters" aria-haspopup="dialog" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(value => !value)}><Icon name="filter" size={16} />Filters{activeFilters > 0 && <span className="wl-count">{activeFilters}</span>}</button>
        {filtersOpen && <>
          <div className="wl-scrim" onClick={() => setFiltersOpen(false)} />
          <div className="wl-popover" role="dialog" aria-label="Filters">
            <span className="wl-handle" aria-hidden="true" />
            <div className="wl-pop-head"><h2>Filters</h2>{(view.stage || view.owner || view.reason) && <button type="button" className="link" onClick={() => update({ stage: '', owner: '', reason: '' })}>Clear</button>}
              <button type="button" className="wl-pop-close" aria-label="Close filters" onClick={() => { setFiltersOpen(false); filterBox.current?.querySelector<HTMLButtonElement>('.wl-filters')?.focus() }}><Icon name="close" size={16} /></button></div>
            <fieldset className="wl-field"><legend>Stage</legend><div className="wl-chipset">
              <button type="button" className="wl-chip" aria-pressed={!view.stage} onClick={() => update({ stage: '' })}>All stages</button>
              {lifecycleStages.map(stage => <button type="button" key={stage} className="wl-chip" aria-pressed={view.stage === stage} onClick={() => update({ stage: view.stage === stage ? '' : stage })}>{stage}{stageCounts[stage] !== undefined && <span>{stageCounts[stage]}</span>}</button>)}
            </div></fieldset>
            <fieldset className="wl-field"><legend>Owner</legend><div className="wl-owner-list">
              <button type="button" className="wl-owner-option" aria-pressed={!view.owner} onClick={() => update({ owner: '' })}><span className="wl-avatar is-all"><Icon name="person" size={13} /></span>All owners</button>
              {data?.owners.map(owner => <button type="button" key={owner.user_id} className="wl-owner-option" aria-pressed={view.owner === owner.user_id} onClick={() => update({ owner: view.owner === owner.user_id ? '' : owner.user_id })}>
                <span className="wl-avatar">{initials(owner.display_name)}</span><ScrollText title={owner.display_name ?? 'Former colleague'}>{owner.display_name ?? 'Former colleague'}{owner.user_id === userId ? ' (you)' : ''}</ScrollText>{!owner.active && <span className="wl-inactive">Inactive</span>}</button>)}
            </div></fieldset>
            {page && reasonChips(page.counts).length > 0 && <fieldset className="wl-field"><legend>Reason</legend><div className="wl-chipset">
              {reasonChips(page.counts).map(reason => <button type="button" key={reason.code} className={`wl-chip sev-${reason.severity}`} aria-pressed={view.reason === reason.code} onClick={() => update(view.reason === reason.code ? { reason: '' } : { reason: reason.code, show: 'attention' })}><SevIcon severity={reason.severity} />{reason.label}<span className="wl-chip-count">{reason.count}</span></button>)}
            </div></fieldset>}
            <div className="wl-pop-foot"><button type="button" className="button primary wl-show" onClick={() => setFiltersOpen(false)}>Show {rowsFound} {rowsFound === 1 ? 'case' : 'cases'}</button></div>
          </div></>}
      </div>
      <span className="wl-grow" />
      <SortMenu value={view.sort} onChange={sort => update({ sort })} />
      {view.sort === 'attention' && <HelpPopover title="How urgent deadlines are ordered">Overdue, then due today, then due within 3 days, then other cases. Dates follow the Sydney calendar; the earliest deadline comes first.</HelpPopover>}
    </div>

    {activeFilters > 0 && <div className="wl-applied" aria-label="Applied filters">
      {view.stage && <span className="wl-chip-applied">Stage: {view.stage}<button aria-label="Remove stage filter" onClick={() => update({ stage: '' })}><Icon name="close" size={12} /></button></span>}
      {view.owner && <span className="wl-chip-applied">Owner: {view.owner === userId ? 'Me' : ownerName}<button aria-label="Remove owner filter" onClick={() => update({ owner: '' })}><Icon name="close" size={12} /></button></span>}
      {view.reason && <span className="wl-chip-applied">Reason: {view.reason === 'confirmed_delay' ? 'Delayed payments' : reasonMeta(view.reason).label}<button aria-label="Remove reason filter" onClick={() => update({ reason: '' })}><Icon name="close" size={12} /></button></span>}
      {view.activeOnly && <span className="wl-chip-applied">In progress · excludes Reconciled <button aria-label="Remove in-progress filter" onClick={() => update({ activeOnly: undefined })}><Icon name="close" size={12} /></button></span>}
      {view.cycle && <span className="wl-chip-applied">Selected payroll cycle <button aria-label="Remove payroll cycle filter" onClick={() => update({ cycle: undefined })}><Icon name="close" size={12} /></button></span>}
      {view.actionStatus && <span className="wl-chip-applied">{view.actionStatus === 'overdue' ? 'Overdue actions' : businessTodayLabel('Actions due today')} <button aria-label="Remove action deadline filter" onClick={() => update({ actionStatus: undefined })}><Icon name="close" size={12} /></button></span>}
      {view.age && <span className="wl-chip-applied">Case age: {view.age} days <button aria-label="Remove case age filter" onClick={() => update({ age: undefined })}><Icon name="close" size={12} /></button></span>}
      <button type="button" className="link wl-clear" onClick={reset}>Clear all</button>
    </div>}

    {updating && <p className="loading-line" role="status"><span className="mini-spinner" />{data ? 'Updating cases…' : 'Loading cases…'}</p>}
    {error ? <div className="state-panel" role="alert"><span className="wl-warning-emoji" aria-hidden="true">⚠️</span><h3>Payment cases unavailable</h3><p>{error}</p><button className="button" onClick={() => setAttempt(n => n + 1)}>Retry</button></div>
      : !page ? <div className="wl-list is-skeleton" aria-hidden="true">{[0, 1, 2, 3].map(index => <div key={index} className="wl-skeleton-row"><span /><span /><span /></div>)}</div>
      : page.items.length === 0
        ? (filtered
          ? <div className="wl-empty"><h3>No matching cases</h3><button className="button" onClick={reset}>Clear filters</button></div>
          : <div className="card wl-allgood" role="status"><span className="wl-ok" aria-hidden="true"><Icon name="check" size={16} /></span><strong>Nothing needs attention</strong><button type="button" className="link" onClick={() => update({ show: 'all' })}>View all</button></div>)
        : <div className="wl-list">
          <div className="wl-columns" aria-hidden="true"><span>Case &amp; time in stage</span><span>What's holding it up</span><span>Payment &amp; deadlines</span><span>Responsible</span><span>Next step</span></div>
          <ul className={`wl-rows ${updating ? 'is-refreshing' : ''}`}>{page.items.map((row, index) =>
            <Row key={row.case_id} index={index} row={row} today={today} expanded={open === row.case_id} revision={`${row.updated_at}:${attempt}`}
              onToggle={() => setOpen(previous => previous === row.case_id ? null : row.case_id)} onClose={() => close(row.case_id)} />)}</ul>
        </div>}

    {page && !error && page.total > 0 && <nav className="wl-pages" aria-label="Case pages"><span>{pageLabel(page)}</span>{page.total > page.limit && <div>
      <button type="button" className="button" disabled={updating || view.page <= 1} onClick={() => setView(previous => ({ ...previous, page: previous.page - 1 }))}>Previous page</button>
      <button type="button" className="button" disabled={updating || view.page * PAGE_SIZE >= page.total} onClick={() => setView(previous => ({ ...previous, page: previous.page + 1 }))}>Next page</button>
    </div>}</nav>}
  </section>
}

/** Sort as a compact menu: the current order on the button, the choices with a check mark. */
function SortMenu({ value, onChange }: { value: ListSort; onChange: (sort: ListSort) => void }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const current = SORTS.find(sort => sort.value === value) ?? SORTS[0]
  useEffect(() => {
    if (!open) return
    box.current?.querySelector<HTMLElement>('[aria-checked=true]')?.focus()
    const outside = (event: Event) => { if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return
    const items = [...box.current?.querySelectorAll<HTMLElement>('[role=menuitemradio]') ?? []]
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setOpen(false); button.current?.focus() }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus() }
    else if (event.key === 'Tab') setOpen(false)
  }
  return <div className="wl-sortmenu" ref={box} onKeyDown={keys}>
    <button ref={button} type="button" className="button wl-sort-button" aria-haspopup="menu" aria-expanded={open} aria-label={`Sort cases: ${current.label}`} onClick={() => setOpen(previous => !previous)}>
      <Icon name="sort" size={15} /><span className="wl-sort-key">Sort</span><span className="wl-sort-value">{current.label}</span><span className="wl-caret" aria-hidden="true"><Icon name="chevron" size={14} /></span></button>
    {open && <div className="wl-menu" role="menu" aria-label="Sort cases">{SORTS.map(sort => <button type="button" role="menuitemradio" key={sort.value} aria-checked={sort.value === value}
      onClick={() => { onChange(sort.value); setOpen(false); button.current?.focus() }}><span className="wl-check" aria-hidden="true">{sort.value === value && <Icon name="check" size={14} />}</span>{sort.label}</button>)}</div>}
  </div>
}

/** Where open Cases are waiting: count per stage and the longest recorded time there. */
function StageWaits({ entries, selected, onSelect }: {
  entries: NonNullable<Loaded['page']['bottlenecks']>; selected: string; onSelect: (stage: string) => void
}) {
  const busiest = Math.max(...entries.map(entry => entry.count), 1)
  return <div className="wl-stage-waits" role="group" aria-label="Where open cases are waiting">
    <span className="wl-summary-label">Waiting by stage<HelpPopover title="Waiting by stage">Open Cases in each stage and the longest time since that stage was recorded. Choosing a stage lists its Cases, longest wait first. Times are Sydney calendar days, not an SLA.</HelpPopover></span>
    <ol>{entries.map(entry => {
      const wait = entry.longest_days == null ? (entry.count ? 'start not recorded' : '') : entry.longest_days === 0 ? 'entered today' : `longest ${entry.longest_days} ${entry.longest_days === 1 ? 'day' : 'days'}`
      return <li key={entry.stage}><button type="button" className="wl-stage-wait" aria-pressed={selected === entry.stage} disabled={!entry.count && selected !== entry.stage}
        aria-label={`${entry.stage}: ${entry.count} open ${entry.count === 1 ? 'case' : 'cases'}${wait ? `, ${wait}` : ''}${entry.unrecorded && entry.longest_days != null ? `, ${entry.unrecorded} without a recorded start` : ''}`}
        onClick={() => onSelect(entry.stage)}>
        <span className="wl-stage-wait-name">{entry.stage}</span>
        <strong>{entry.count}</strong>
        <span className="wl-stage-wait-bar" aria-hidden="true"><span style={{ width: `${(entry.count / busiest) * 100}%` }} /></span>
        <span className="wl-stage-wait-age">{wait || 'None open'}</span>
      </button></li>
    })}</ol>
  </div>
}

/** A simple stage badge; the full journey belongs in the Case. */
function StageChip({ stage }: { stage: string }) {
  const index = (lifecycleStages as readonly string[]).indexOf(stage)
  return <span className={`wl-stage-chip${stage === 'Reconciled' ? ' is-done' : ''}`}>{stage}
    {index >= 0 && <span className="sr-only">, stage {index + 1} of {lifecycleStages.length}</span>}</span>
}

/** Keep all findings in reading order, including repeated findings of the same kind. */
function MoreReasons({ others }: { others: ReturnType<typeof orderedReasons> }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const wrapper = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => { if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false) }
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); button.current?.focus() } }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  const label = others.map(reason => reason.label).join(', ')
  return <div className="wl-other-findings" ref={wrapper}>
    <button ref={button} type="button" className="wl-findings-toggle" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={`${others.length} more ${others.length === 1 ? 'reason' : 'reasons'}: ${label}`} onClick={() => setOpen(value => !value)}>
      {open ? 'Hide additional findings' : others.length === 1 ? others[0].label : `Show ${others.length} more findings`}
    </button>
    {open && <ul id={listId} aria-label="Additional findings">
      {others.map(reason => <li key={reason.index}><strong>{reason.label}</strong> {reason.text}</li>)}
    </ul>}
  </div>
}

function Row({ row, index, today, expanded, revision, onToggle, onClose }: {
  row: ListRow; index: number; today: string; expanded: boolean; revision: string; onToggle: () => void; onClose: () => void
}) {
  const reasons = orderedReasons(row)
  const lead = reasons[0]
  const difference = differenceView(row, reconciliationMoney)
  const due = dueView(row, today)
  const panelId = `case-review-${row.case_id}`
  const owner = row.owner ?? 'Unknown owner'
  const hasAction = !!row.next_action?.trim()
  const completed = row.stage === 'Reconciled' && !lead && !hasAction
  const suggestion = hasAction || completed ? undefined : suggestedFollowUp(row, lead?.code)
  // The whole row opens the summary; links and buttons inside keep their own meaning.
  const rowClick = (event: MouseEvent<HTMLDivElement>) => { if (!(event.target as HTMLElement).closest('a, button, .wl-other-findings')) onToggle() }
  const escape = (event: KeyboardEvent<HTMLDivElement>) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }
  return <li className={`wl-row ${expanded ? 'is-open' : ''} ${lead ? `has-attention sev-${lead.severity}` : ''}`} data-demo-case-id={row.case_id} style={{ '--i': Math.min(index, 12) } as CSSProperties}>
    <div className="wl-row-main" onClick={rowClick}>
      <div className="wl-case">
        <div className="wl-case-text">
          <a className="wl-title" href={caseDetailPath(row.case_id)} title={`${shortCaseLabel(row.case_id)} · Payment ID ${row.payment_id}`}>{row.subject}</a>
          <span className="wl-sub"><StageChip stage={row.stage} /><span className="wl-case-id">#{row.case_id}</span>{row.pay_cycle && <span className="wl-cycle"><Icon name="calendar" size={12} />{row.pay_cycle}</span>}</span>
          <span className="wl-stage-age" title={row.stage_recorded_at ? `Stage recorded ${formatDeadline(row.stage_recorded_at)}. Calendar days in Sydney, not an SLA overdue count.` : undefined}>
            {row.stage === 'Reconciled'
              ? row.stage_recorded_at ? `Completion recorded ${formatDeadline(row.stage_recorded_at)}` : 'Completion time not recorded'
              : row.stage_recorded_at && row.days_in_stage != null
                ? `Stage recorded · ${row.days_in_stage} ${row.days_in_stage === 1 ? 'day' : 'days'} ago`
                : 'Stage start not recorded'}
          </span>
        </div>
      </div>
      <div className="wl-reasons" data-label="Needs attention">
        {lead
          ? <><span className={`wl-tag sev-${lead.severity}`}><SevIcon severity={lead.severity} /><span className="wl-tag-text">{lead.label}</span></span>
            <span className="wl-reason-text">{lead.text.replace(/^Missing calculation inputs: /, 'Add ')}</span>
            {reasons.length > 1 && <MoreReasons others={reasons.slice(1)} />}</>
          : <span className="wl-clear-tag"><Icon name="check" size={13} />On track</span>}</div>
      <div className="wl-metrics">
        <div className={`wl-diff is-${difference.tone}`} data-label="Payment vs expected"><span className="wl-cell-main">{difference.text}</span>{difference.note && <span className="wl-cell-note">{difference.note}</span>}</div>
        {row.payment_assessment?.expected && row.payment_assessment.actual && <div className="wl-payment-amounts"><span>Expected · {reconciliationMoney(row.payment_assessment.expected)}</span><span>Actual · {reconciliationMoney(row.payment_assessment.actual)}</span></div>}
        <div className={`wl-due ${due.urgent ? 'is-urgent' : ''} ${due.none ? 'is-none' : ''}`} data-label="Next deadline" title={row.deadline ? `${row.deadline_label ?? 'Deadline'} · ${formatDeadline(row.deadline)}` : undefined}>
          <span className="wl-cell-main">{due.urgent && <Icon name="clock" size={13} />}{due.text}</span>{due.note && <span className="wl-cell-note">{due.note}</span>}</div>
        {row.payroll_deadline && <div className="wl-payroll-deadline" title={row.payroll_deadline_source ? `Source: ${row.payroll_deadline_source}` : undefined}>
          <span className="wl-cell-note">{row.payroll_deadline_label ?? 'Payroll cutoff'}</span><span className="wl-cell-main">{formatDeadline(row.payroll_deadline)}</span>
        </div>}
        {row.payroll_state === 'not_configured' && <span className="wl-payroll-deadline wl-cell-note">{row.payroll_deadline ? 'Payroll reminder threshold not configured' : 'Payroll timing not configured'}</span>}
      </div>
      <div className="wl-owner" data-label="Owner"><span className={`wl-avatar${row.owner_active ? '' : ' is-inactive'}`} aria-hidden="true">{initials(row.owner)}</span>
        <span className="wl-owner-text"><span className="wl-owner-name">{owner}</span>{!row.owner_active && <span className="wl-inactive">Inactive</span>}</span></div>
      <div className="wl-row-actions">
        <p className={`wl-action-description${hasAction ? '' : ' is-missing'}`}>{hasAction ? markdownText(row.next_action!) : completed ? 'Complete. No further steps.' : 'No follow-up recorded.'}</p>
        {row.follow_up_contacts?.map(contact => <p className="wl-action-deadline" key={contact.label}><strong>{contact.label}</strong> · {contact.value}</p>)}
        {suggestion && <p className="wl-action-deadline">Suggested follow-up · {suggestion}</p>}
        {hasAction && row.next_action_deadline && <span className="wl-action-deadline">Follow-up due {formatDeadline(row.next_action_deadline)}</span>}
        {!completed && <a className="wl-follow-up-link" href={`${caseDetailPath(row.case_id)}#case-coordination`}>{hasAction ? 'Update follow-up' : 'Record who to contact and what to do'}<Icon name="arrow" size={14} /></a>}
        <a className="button wl-next" href={`${caseDetailPath(row.case_id)}${lead ? `#${lead.section}` : ''}`}>{lead ? reasonAction(lead.code) : 'Open case'}<Icon name="arrow" size={15} /></a>
        <button type="button" id={`case-toggle-${row.case_id}`} className="wl-toggle" aria-expanded={expanded} aria-controls={expanded ? panelId : undefined} aria-label={`${expanded ? 'Hide' : 'Review'} ${row.subject}`} onClick={onToggle}>{expanded ? 'Close preview' : 'Preview'}<Icon name="chevron" size={14} /></button>
      </div>
    </div>
    {expanded && <div className="wl-panel" onKeyDown={escape}>
      <CaseReview summary={{ id: row.case_id, subject: row.subject, version: revision }} regionId={panelId} showReasons={false}
        attention={row.reasons.length > 0 && <div className="wl-why"><h3>Why it needs attention</h3><ul>{reasons.map(meta => {
          const businessTime = ['payroll_risk', 'action_due'].includes(meta.code) && viewerTimeZone() !== DUE_TIME_ZONE
          return <li key={meta.index} className={`sev-${meta.severity}`}><SevIcon severity={meta.severity} /><div><strong>{meta.label}{businessTime && ' · Sydney business calendar'}</strong><p>{meta.text}</p></div><a href={`${caseDetailPath(row.case_id)}#${meta.section}`}>Go to {meta.sectionLabel}<Icon name="arrow" size={14} /></a></li>
        })}</ul></div>} />
    </div>}
  </li>
}
