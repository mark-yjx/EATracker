import { useEffect, useState, useId } from 'react'
import { getTeamInsights, type TeamInsights, type ReportDateRange } from '../api/insights.ts'
import { getPayrollCycles, type Cycle } from '../api/payroll.ts'
import { useReviewScope } from '../reconciliation/useReconciliation.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { formatDate } from '../ui/display.tsx'
import { usePageTitle } from '../pageTitle.ts'
import Freshness from '../ui/Freshness.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import FieldLabel from '../ui/FieldLabel.tsx'
import FilterSelect from '../ui/FilterSelect.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import Icon from '../ui/Icon.tsx'
import './management.css'
import InsightBreakdownList from './InsightBreakdownList.tsx'
import ActivityPanel from './ActivityPanel.tsx'
import SectionTabs from '../ui/SectionTabs.tsx'
import { ApiError } from '../api/http.ts'
import { businessTodayLabel, deadlineCalendarDay } from '../dateTime.ts'
import './insights-workspace.css'

class ReportScopeError extends Error {}

const riskLabels: Record<string, string> = {
  blocked: 'Blocked work', inactive_owner: 'Inactive owner', payroll_risk: 'Payroll deadline risk',
  action_due: 'Action due', payment_review: 'Payment review', finance_follow_up: 'Finance follow-up', missing_information: 'Missing information',
  late_payment: 'Payment follow-up', reapproval_required: 'Approval needed again',
}
/** A reason the page has no wording for yet is still readable: `new_reason` shows as `New reason`. */
export const riskLabel = (key: string): string => riskLabels[key] ?? (key.charAt(0).toUpperCase() + key.slice(1).replace(/_/g, ' '))
export function insightLink(cycle: string, filters: Record<string, string | undefined> = {}): string {
  const query = new URLSearchParams({ view: 'workspace', show: 'all', active: '1', ...(cycle ? { cycle } : {}), ...Object.fromEntries(Object.entries(filters).filter((entry): entry is [string, string] => entry[1] !== undefined)) })
  return `/?${query}`
}
export function elapsedDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—'
  if (seconds < 60) return '<1m'
  const minutes = Math.round(seconds / 60), days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60)
  return days ? `${days}d${hours ? ` ${hours}h` : ''}` : hours ? `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ''}` : `${minutes}m`
}
export default function InsightsPage() {
  const scope = useReviewScope()
  return <TeamInsightsPage key={scope} />
}
function TeamInsightsPage() {
  usePageTitle('Reports')
  const identity = useOptionalAuth()?.identity
  const supervisor = !!identity?.capabilities.includes('case_supervisor')
  const [reportScope, setReportScope] = useState<'me' | 'team'>(supervisor ? 'team' : 'me')
  const [section, setSection] = useState<'overview' | 'allocation' | 'activity'>('overview')
  const [days, setDays] = useState(30)
  const [period, setPeriod] = useState('30')
  const [range, setRange] = useState<ReportDateRange>()
  const [draftRange, setDraftRange] = useState<ReportDateRange>({ start: '', end: '' })
  const [rangeError, setRangeError] = useState('')
  const [rangeOpen, setRangeOpen] = useState(false)
  const today = deadlineCalendarDay(new Date().toISOString())
  const [cycle, setCycle] = useState('')
  const [cycles, setCycles] = useState<Cycle[]>([])
  const [cycleError, setCycleError] = useState('')
  const tabsId = useId()
  const requestKey = JSON.stringify([identity?.user.id, supervisor, reportScope, cycle, days, range?.start, range?.end])
  const [snapshot, setSnapshot] = useState<{ key: string; data: TeamInsights } | null>(null)
  const data = snapshot?.key === requestKey && (reportScope === 'me' || supervisor) ? snapshot.data : null
  const setData = (value: TeamInsights | null) => setSnapshot(value ? { key: requestKey, data: value } : null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  useEffect(() => { const timer = setInterval(() => setAttempt(n => n + 1), 60_000); return () => clearInterval(timer) }, [])
  useEffect(() => {
    const controller = new AbortController()
    setCycleError('')
    getPayrollCycles(controller.signal).then(rows => { if (!controller.signal.aborted) setCycles(rows) })
      .catch(() => { if (!controller.signal.aborted) setCycleError('Cycle filters are unavailable. Current totals remain available.') })
    return () => controller.abort()
  }, [attempt])
  useEffect(() => {
    const controller = new AbortController()
    if (!data) setError('')
    if (!supervisor && reportScope === 'team') { setData(null); setReportScope('me'); return () => controller.abort() }
    setRefreshing(true)
    const pending = range ? getTeamInsights(cycle, days, controller.signal, reportScope, range) : getTeamInsights(cycle, days, controller.signal, reportScope)
    pending.then(result => {
      if (controller.signal.aborted) return
      if (result.scope !== reportScope || reportScope === 'me' && (!result.scope_user_id || identity?.user.id && result.scope_user_id !== identity.user.id)) throw new ReportScopeError('The report scope could not be verified. Refresh before reviewing.')
      setData(result)
      setError('')
    }).catch(cause => {
      if (controller.signal.aborted) return
      // A transient refresh failure retains only the already-verified, same-filter snapshot.
      // Permission failures or a mismatched identity must remove it immediately.
      if (cause instanceof ReportScopeError || cause instanceof ApiError && [401, 403].includes(cause.status)) setData(null)
      setError(cause instanceof Error ? cause.message : 'Insights could not be loaded.')
    }).finally(() => { if (!controller.signal.aborted) setRefreshing(false) })
    return () => controller.abort()
  }, [cycle, days, range, attempt, reportScope, identity?.user.id, supervisor])
  const choosePeriod = (value: string) => {
    setRangeError('')
    if (value !== 'custom') { setPeriod(value); setRange(undefined); setDays(Number(value)); return }
    setDraftRange(range ?? { start: data?.activity.start ?? new Date(Date.parse(today) - (days - 1) * 86_400_000).toISOString().slice(0, 10), end: data?.activity.end ?? today })
    setRangeOpen(true)
  }
  const applyRange = () => {
    const { start, end } = draftRange
    const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
    const message = !validDate(start) || !validDate(end) ? 'Choose a valid start and end date.'
      : start > end ? 'End date must be on or after start date.'
      : end > today ? 'End date cannot be after today in Sydney.'
      : (Date.parse(end) - Date.parse(start)) / 86_400_000 >= 366 ? 'Choose a range of up to 366 calendar days.' : ''
    setRangeError(message)
    if (!message) { setRange({ start, end }); setPeriod('custom'); setRangeOpen(false) }
  }
  const personal = reportScope === 'me'
  const link = (filters: Record<string, string | undefined> = {}) => insightLink(cycle, { ...filters, ...(personal ? { owner: data?.scope_user_id ?? identity?.user.id ?? '__unavailable__' } : {}) })
  const workloadLabel = personal ? 'My workload totals' : 'Team workload totals'
  const attentionReasons = data ? Object.entries(data.risks).sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, label: riskLabel(key), count, href: link({ reason: key }) })) : []
  const activeReasons = attentionReasons.filter(reason => reason.count > 0)
  const otherReasons = attentionReasons.filter(reason => reason.count === 0)
  return <div className="page management-page insights-page insights-redesign">
    <header className="management-heading insights-heading">
      <div><span className="insights-eyebrow">OPERATIONS</span><div className="insights-title"><h1>Reports</h1><HelpPopover title="About Reports"><p>{personal ? 'Queue: current assignments. Activity counts events you recorded, including after handover.' : 'Queue: work assigned within your team.'} A case can have several attention reasons.</p><p>Cycle uses the current case assignment. Dates filter activity and completions only, using inclusive Sydney dates.</p></HelpPopover></div><p className="insights-subtitle">Queue, workload and recorded activity.</p></div>
      <button type="button" className="button insights-refresh-button" aria-label="Refresh insights" disabled={refreshing} onClick={() => setAttempt(n => n + 1)}><span className={refreshing ? 'insights-refreshing-icon' : ''}><Icon name="refresh" size={17} /></span><span>{refreshing ? 'Refreshing…' : 'Refresh'}</span></button>
    </header>
    <div className="insights-filterbar" role="group" aria-label="Insights filters">
      {supervisor ? <div className="insights-scope-control"><span>View</span><div className={`insights-scope-switch${personal ? ' is-personal' : ''}`} role="group" aria-label="Insights scope"><button type="button" aria-pressed={!personal} onClick={() => setReportScope('team')}><Icon name="grid" size={15} />Team</button><button type="button" aria-pressed={personal} onClick={() => setReportScope('me')}><Icon name="person" size={15} />My work</button></div></div> : <div className="insights-personal-label"><Icon name="person" size={17} />My work</div>}
      <FilterSelect label="Payroll cycle" caption="Payroll cycle" className="insights-cycle-filter" value={cycle} onChange={setCycle} options={[{ value: '', label: 'All cycles' }, ...cycles.map(item => ({ value: item.id, label: item.label, description: item.active ? undefined : 'Inactive cycle' }))]} />
      {section !== 'allocation' && <FilterSelect label="Activity period" className="insights-period-filter" value={period} onChange={choosePeriod} options={[{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }, { value: 'custom', label: 'Custom dates', description: 'Choose a start and end date' }]} />}
      {range && section !== 'allocation' && <button type="button" className="insights-range-chip" onClick={() => choosePeriod('custom')}><Icon name="calendar" size={15} /><span>{formatDate(range.start)} – {formatDate(range.end)}</span><span>Edit</span></button>}
      <div className={`insights-fetch-progress${refreshing ? ' is-active' : ''}`} aria-hidden="true" />
    </div>
    {rangeOpen && <ResponsiveDialog open title="Choose activity dates" onClose={() => setRangeOpen(false)} footer={<><button type="button" className="button" onClick={() => setRangeOpen(false)}>Cancel</button><button className="button primary" type="submit" form={`${tabsId}-date-form`}>Apply dates<Icon name="arrow" size={16} /></button></>}>
      <form id={`${tabsId}-date-form`} className="insights-range-form" aria-label="Report date range" noValidate onSubmit={event => { event.preventDefault(); applyRange() }}>
        <p>Activity and completions within these Sydney dates.</p>
        <div className="insights-range-fields"><div className="field"><FieldLabel htmlFor={`${tabsId}-start-date`} label="Start date" help="Dates are inclusive. Choose up to 366 days, ending today or earlier in Sydney." /><input id={`${tabsId}-start-date`} type="date" value={draftRange.start} max={today} aria-invalid={!!rangeError} aria-describedby={rangeError ? `${tabsId}-range-error` : undefined} onChange={event => { setDraftRange(previous => ({ ...previous, start: event.target.value })); setRangeError('') }} /></div>
        <label className="field">End date<input type="date" value={draftRange.end} max={today} aria-invalid={!!rangeError} aria-describedby={rangeError ? `${tabsId}-range-error` : undefined} onChange={event => { setDraftRange(previous => ({ ...previous, end: event.target.value })); setRangeError('') }} /></label></div>
        {rangeError && <p className="insights-range-error" id={`${tabsId}-range-error`} role="alert"><span aria-hidden="true">⚠️ </span>{rangeError}</p>}
      </form>
    </ResponsiveDialog>}
    {cycleError && <p role="alert">{cycleError} <button className="button" onClick={() => setAttempt(n => n + 1)}>Retry cycles</button></p>}
    <div className="insights-shell"><div className="insights-nav-track" data-section={section}><SectionTabs id={tabsId} label="Insights sections" className="insights-nav" sharedPanelId={`${tabsId}-panel`} value={section} onChange={setSection}
      items={[{ value: 'overview', label: <><Icon name="grid" size={16} />Overview</> }, { value: 'allocation', label: <><Icon name="person" size={16} />{personal ? 'My queue' : 'Work allocation'}</> }, { value: 'activity', label: <><Icon name="chart" size={16} />Processing activity</> }]} /></div><div className="insights-content" role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-tab-${section}`} tabIndex={0} aria-busy={refreshing}>
      {error && data && <div className="insights-refresh-warning" role="alert"><p>Couldn’t refresh. Showing the last successful update.</p><button type="button" className="button" onClick={() => setAttempt(n => n + 1)}>Retry refresh</button></div>}
      {error && !data ? <div className="state-panel" role="alert"><span aria-hidden="true">⚠️</span><h2>Insights unavailable</h2><p>{error}</p><button className="button" onClick={() => setAttempt(n => n + 1)}>Retry insights</button></div> : !data ? <div className="insights-loading" role="status"><span className="sr-only">Loading {personal ? 'your' : 'team'} insights…</span><div aria-hidden="true"><i /><i /><i /></div></div> : <div className="insights-view" key={section}>
        {section === 'overview' && <div className="insight-summary-layout">
          <section className="insight-queue-summary" aria-label={workloadLabel}>
            <div className="insight-panel-heading"><h2>{personal ? 'Your current queue' : 'Current team queue'}</h2><span>{error ? 'Last successful snapshot' : 'Current snapshot'}</span></div>
            <div className="insight-metrics queue-metrics"><a className="queue-total" href={link()}><span>In progress</span><strong key={data.total}>{data.total}</strong><span className="metric-action">Open queue ↗</span></a><a className="queue-attention" href={link({ show: 'attention' })}><span>{data.needs_attention > 0 && <span aria-hidden="true">⚠️ </span>}Needs attention</span><strong key={data.needs_attention}>{data.needs_attention}</strong><span className="metric-action">{data.total ? Math.round(data.needs_attention / data.total * 100) : 0}% of current queue</span></a></div>
            <div className="queue-health-bar" role="img" aria-label={`${data.needs_attention} need attention; ${Math.max(0, data.total - data.needs_attention)} have no flagged issue`}><span style={{ width: `${data.total ? data.needs_attention / data.total * 100 : 0}%` }} /></div>
            <div className="queue-deadline-links"><a href={link({ due: 'overdue' })}><span className="queue-dot is-overdue" /><strong>{data.overdue}</strong><span>Overdue actions</span><span aria-hidden="true">↗</span></a><a href={link({ due: 'due_today' })}><span className="queue-dot is-due" /><strong>{data.due_today}</strong><span>{businessTodayLabel()}</span><span aria-hidden="true">↗</span></a></div>
          </section>
          <CompletionPanel data={data.completion} personal={personal} />
        </div>}
        {section === 'activity' && <CompletionPanel data={data.completion} personal={personal} compact />}
        {section !== 'allocation' && <ActivityPanel key={`${reportScope}:${cycle}:${days}:${range?.start}:${range?.end}`} data={data.activity} detailed={section === 'activity'} personal={personal} />}
        {!data.total && <div className="management-empty insight-empty"><h2>No work in progress in this scope</h2><a className="button" href={link({ active: '0' })}>View completed and open cases</a></div>}
        {!!data.total && <>
          <section hidden={section !== 'allocation'} className="management-section" aria-labelledby="allocation-heading"><div className="section-toolbar"><h2 id="allocation-heading">{personal ? 'My queue' : 'Work allocation'}</h2><span className="insight-section-count">{data.total} in progress</span></div>
            <div className="allocation-table"><table><thead><tr><th scope="col">{personal ? 'Owner' : 'Colleague'}</th><th scope="col">In progress</th><th scope="col">Needs attention</th><th scope="col">Overdue</th><th scope="col">{businessTodayLabel()}</th></tr></thead><tbody>{data.owners.map(owner => <tr key={owner.user_id}><th scope="row"><a href={link({ owner: owner.user_id })}>{owner.display_name}</a>{!owner.active && <span className="inactive-owner">Inactive account · reassign work</span>}<span className="owner-load" aria-hidden="true"><i style={{ width: `${owner.total / Math.max(...data.owners.map(item => item.total), 1) * 100}%` }} /></span></th>{[
              { label: 'In progress', count: owner.total, filter: {} }, { label: 'Needs attention', count: owner.needs_attention, filter: { show: 'attention' } }, { label: 'Overdue', count: owner.overdue, filter: { due: 'overdue' } }, { label: businessTodayLabel(), count: owner.due_today, filter: { due: 'due_today' } },
            ].map(item => <td key={item.label} data-label={item.label}><a aria-label={`${owner.display_name}: ${item.count} ${item.label.toLowerCase()}`} href={link({ owner: owner.user_id, ...item.filter })}>{item.count}</a></td>)}</tr>)}</tbody></table></div>
          </section>
          <div hidden={section !== 'overview'} className="insight-breakdowns"><section className="management-section"><div className="insight-panel-heading"><h2>Attention reasons</h2><span>Current queue</span></div>
            {activeReasons.length ? <InsightBreakdownList label="Attention reasons" tone="attention" total={data.total} items={activeReasons} /> : <p className="insights-clear-checks">No flagged attention reasons</p>}
            {otherReasons.length > 0 && <details className="insights-extra-checks"><summary>Other reasons<span>{otherReasons.length}</span></summary><InsightBreakdownList label="Reasons with no flagged cases" tone="attention" total={data.total} items={otherReasons} /></details>}
            {(data.unknown_payroll > 0 || data.unknown_payment > 0) && <p className="insight-warning"><span aria-hidden="true">⚠️ </span>Checks unavailable · {data.unknown_payroll} payroll / {data.unknown_payment} payment</p>}</section>
          <section className="management-section"><div className="insight-panel-heading"><div className="metric-title"><h2>Age of open work</h2><HelpPopover title="How open age is measured"><p>Time since creation for cases still in progress. The activity period does not limit this snapshot; age groups use Sydney calendar days.</p>{data.open_age_excluded_count > 0 && <p className="metric-exclusions">{data.open_age_excluded_count} cases excluded because their timestamps are invalid.</p>}</HelpPopover></div><span>Since creation</span></div><div className="open-age-summary"><span>Average open age</span><strong>{elapsedDuration(data.average_open_age_seconds)}</strong><span>{data.open_age_sample_count} cases</span></div><InsightBreakdownList label="Open case age groups" tone="age" total={data.total} items={Object.entries(data.ages).map(([key, count]) => ({ key, label: `${key} days`, count, href: link({ age: key }) }))} /><h3 className="stage-breakdown-heading">By stage</h3><InsightBreakdownList label="Open cases by stage" tone="stage" total={data.total} items={Object.entries(data.stages).filter(([stage]) => stage !== 'Reconciled').map(([stage, count]) => ({ key: stage, label: stage, count, href: link({ stage }) }))} /></section></div>
        </>}
      </div>}
      <footer className="insights-footnote">
        {data?.evaluated_at && <Freshness value={data.evaluated_at} />}
        <span>{refreshing ? 'Updating report…' : 'Refreshes automatically every minute'}</span>
      </footer>
    </div></div>
  </div>
}
function CompletionPanel({ data, personal, compact = false }: { data: TeamInsights['completion']; personal: boolean; compact?: boolean }) {
  return <section className={`completion-panel${compact ? ' is-compact' : ''}`} aria-label="Case processing time">
    <div className="insight-panel-heading"><div className="metric-title"><h2>Case processing time</h2><HelpPopover title="How processing time is measured"><p>Elapsed time from case creation to its latest recorded reconciliation in this period. Includes waiting time; this is not hands-on effort or a staff performance score.</p><p><strong>Median</strong> is the middle duration. <strong>90th percentile</strong> is the duration within which 90% of qualifying cases finished.</p>{personal && <p>Only reconciliations recorded by you count here.</p>}{data.excluded_count > 0 && <p className="metric-exclusions">{data.excluded_count} excluded: {[data.exclusions.reopened > 0 && `${data.exclusions.reopened} reopened`, data.exclusions.invalid_timestamps > 0 && `${data.exclusions.invalid_timestamps} invalid timestamps`].filter(Boolean).join('; ')}.</p>}{data.missing_history_count > 0 && <p className="metric-exclusions">{data.missing_history_count} {data.missing_history_count === 1 ? 'case lacks' : 'cases lack'} completion history.</p>}</HelpPopover></div><span>Elapsed</span></div>
    <div className="completion-primary"><div><span>Average</span><strong>{elapsedDuration(data.average_seconds)}</strong></div><p><strong>{data.sample_count}</strong> {data.sample_count === 1 ? 'case' : 'cases'} completed{personal ? ' by you' : ''}<span>{formatDate(data.start)} – {formatDate(data.end)}</span></p></div>
    <dl className="completion-distribution"><div><dt>Median</dt><dd>{elapsedDuration(data.median_seconds)}</dd></div><div><dt>90th percentile</dt><dd>{elapsedDuration(data.p90_seconds)}</dd></div></dl>
    {!data.sample_count && <p className="completion-empty">No qualifying completions in this period</p>}
  </section>
}
