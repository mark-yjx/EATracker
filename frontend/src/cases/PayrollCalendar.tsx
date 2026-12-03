import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import FieldLabel from '../ui/FieldLabel.tsx'
import { useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { getPayrollCycles, getPayrollHistory, getPayrollSettings, savePayrollCycle, savePayrollSettings, type Cycle, type CycleValues, type PayrollHistory, type PayrollSettings } from '../api/payroll.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import { formatDeadline, formatDate } from '../ui/display.tsx'
import { deadlineInput, deadlineInstant, deadlineCalendarDay, viewerTimeZone, DUE_TIME_ZONE } from '../dateTime.ts'
import { DraftReview, FieldError, fieldErrorProps, responseFields, valuesMatch, writeFailure, type WriteFailure } from '../ui/formRecovery.tsx'
import TimeInputZoneHint from '../ui/TimeInputZoneHint.tsx'
import SectionTabs from '../ui/SectionTabs.tsx'
import FilterSelect from '../ui/FilterSelect.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'
import Icon from '../ui/Icon.tsx'
import { calendarOffset, currentCycle, cycleState, sydneyToday } from './payrollView.ts'
import PayrollOverview from './PayrollOverview.tsx'
import PayrollHistoryList from './PayrollHistoryList.tsx'
import './coordination.css'
import './management.css'
import './payroll-actions.css'
import './payroll-workspace.css'

const blankCycle = (): Cycle => ({ id: crypto.randomUUID(), version: 0, label: '', period_start: '', period_end: '', cutoff: '', pay_date: '', source: '', active: true })

export default function PayrollCalendar({ onChange }: { onChange: () => void }) {
  const identity = useOptionalAuth()?.identity
  const supervisor = !!identity?.capabilities.includes('case_supervisor') && identity.capabilities.includes('operations')
  const [data, setData] = useState<{ settings: PayrollSettings; cycles: Cycle[] } | null>(null)
  const [tab, setTab] = useState<'cycles' | 'reminders' | 'history'>('cycles')
  const [cycleFilter, setCycleFilter] = useState<'active' | 'past' | 'inactive'>('active')
  const [cycleSearch, setCycleSearch] = useState('')
  const [sourceDetails, setSourceDetails] = useState<{ label: string; content: string } | null>(null)
  const [mode, setMode] = useState<'settings' | 'cycle' | null>(null)
  const [contact, setContact] = useState('')
  const [days, setDays] = useState('')
  const [special, setSpecial] = useState({ date: '', label: '', source: '' })
  const [cycle, setCycle] = useState<Cycle | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [editZone, setEditZone] = useState(viewerTimeZone)
  const [settingsVersion, setSettingsVersion] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [review, setReview] = useState<WriteFailure | null>(null)
  const [reviewData, setReviewData] = useState<{ settings: PayrollSettings; cycles: Cycle[]; history: PayrollHistory[] } | null>(null)
  const pending = useRef<{ values: Record<string, unknown>; version: number; id: string; reason: string; mode: 'settings' | 'cycle' } | null>(null)
  const tabsId = useId()
  const [discard, setDiscard] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [history, setHistory] = useState<PayrollHistory[]>([])
  const [historyId, setHistoryId] = useState(identity?.operations_team_id ?? '')
  const [historyOffset, setHistoryOffset] = useState(0)
  const [historyError, setHistoryError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [now, setNow] = useState(() => new Date())
  const today = sydneyToday()
  const initial = useRef('')
  const epoch = useRef(0)
  const dirty = mode !== null && initial.current !== JSON.stringify({ contact, days, special, cycle, reason })
  useUnsavedChanges(dirty || busy)
  useEffect(() => () => { ++epoch.current }, [])
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 60_000); return () => clearInterval(timer) }, [])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setLoadError('')
    Promise.all([getPayrollSettings(controller.signal), getPayrollCycles(controller.signal)])
      .then(([settings, cycles]) => { if (!controller.signal.aborted) { setData({ settings, cycles }); setLoading(false) } })
      .catch(cause => { if (!controller.signal.aborted) { setLoadError(cause instanceof Error ? cause.message : 'Payroll could not be loaded.'); setLoading(false) } })
    return () => controller.abort()
  }, [attempt])
  useEffect(() => {
    if (!historyId || tab !== 'history') return
    const controller = new AbortController()
    setHistory([]); setHistoryLoading(true); setHistoryError('')
    getPayrollHistory(historyId, historyOffset, controller.signal).then(rows => { if (!controller.signal.aborted) { setHistory(rows); setHistoryLoading(false) } })
      .catch(cause => { if (!controller.signal.aborted) { setHistoryError(cause instanceof Error ? cause.message : 'History unavailable.'); setHistoryLoading(false) } })
    return () => controller.abort()
  }, [tab, historyId, historyOffset, attempt])
  const showHistory = (id: string) => {
    setHistoryId(id); setHistoryOffset(0); setTab('history')
    requestAnimationFrame(() => document.getElementById(`${tabsId}-tab-history`)?.focus())
  }
  const start = (next: 'settings' | 'cycle', selected?: Cycle) => {
    if (!data || loading || loadError) return
    if (pending.current && review) { setMode(pending.current.mode); setError('Review the previous save outcome before starting another change. Your draft is kept.'); return }
    const zone = viewerTimeZone()
    const values = { contact: data.settings.escalation_contact ?? '', days: data.settings.warning_days === null ? '' : String(data.settings.warning_days), special: { date: deadlineInput(data.settings.special_deadline ?? '', zone), label: data.settings.special_label ?? '', source: data.settings.special_source ?? '' }, cycle: selected ? { ...selected, cutoff: deadlineInput(selected.cutoff, zone) } : blankCycle(), reason: '' }
    initial.current = JSON.stringify(values)
    setContact(values.contact); setDays(values.days); setSpecial(values.special); setCycle(values.cycle); setReason('')
    setMode(next); setError(''); setFields({}); setNotice(''); setReview(null); setReviewData(null); setDiscard(false); setEditZone(zone); setSettingsVersion(data.settings.version); pending.current = null
  }
  const close = () => { if (busy) return; if (dirty) setDiscard(true); else setMode(null) }
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!data || !supervisor || busy || review) return
    const invalid: Record<string, string> = {}
    if (!reason.trim()) invalid.reason = 'Give a reason for the configuration change.'
    if (mode === 'settings') {
      if (days !== '' && (!/^\d+$/.test(days) || Number(days) > 365)) invalid.warning_days = 'Enter 0–365 whole calendar days, or leave blank.'
      if ([special.date, special.label.trim(), special.source.trim()].some(Boolean)) {
        if (!special.date) invalid.special_deadline = 'Enter the special deadline.'
        if (!special.label.trim()) invalid.special_label = 'Give this deadline a label.'
        if (!special.source.trim()) invalid.special_source = 'Enter the source of this deadline.'
      }
    }
    if (mode === 'cycle' && cycle) {
      for (const [key, label] of [['label', 'Cycle label'], ['period_start', 'Period start'], ['period_end', 'Period end'], ['cutoff', 'Payroll cutoff'], ['pay_date', 'Pay date'], ['source', 'Calendar source']] as const) if (!cycle[key].trim()) invalid[key] = `${label} is required.`
      if (cycle.period_start && cycle.period_end && cycle.period_start > cycle.period_end) invalid.period_end = 'Period end must be on or after period start.'
    }
    let specialInstant: string | null = null
    let cutoffInstant = ''
    try {
      if (mode === 'settings' && special.date) specialInstant = deadlineInstant(special.date, editZone)
      if (mode === 'cycle' && cycle?.cutoff) cutoffInstant = deadlineInstant(cycle.cutoff, editZone)
    } catch (cause) { invalid[mode === 'settings' ? 'special_deadline' : 'cutoff'] = (cause as Error).message }
    if (mode === 'cycle' && cycle?.pay_date && cutoffInstant && cycle.pay_date < deadlineCalendarDay(cutoffInstant, DUE_TIME_ZONE)) invalid.pay_date = 'Pay date must be on or after the cutoff’s Sydney calendar date.'
    if (Object.keys(invalid).length) { setFields(invalid); setError('Check the highlighted fields. Your draft has been kept.'); return }
    const generation = epoch.current
    setBusy(true); setError(''); setFields({})
    try {
      if (mode === 'settings') {
        const values = { escalation_contact: contact.trim() || null, warning_days: days === '' ? null : Number(days), special_deadline: specialInstant, special_label: special.label.trim() || null, special_source: special.source.trim() || null }
        pending.current = { values, version: settingsVersion, id: identity?.operations_team_id ?? '', reason: reason.trim(), mode: 'settings' }
        await savePayrollSettings({ ...values, expected_version: settingsVersion, reason: reason.trim() })
      }
      else if (mode === 'cycle' && cycle) {
        const { id, version, ...values } = cycle
        const payload = { ...values, label: values.label.trim(), source: values.source.trim(), cutoff: cutoffInstant }
        pending.current = { values: payload, version, id, reason: reason.trim(), mode: 'cycle' }
        await savePayrollCycle(id, { ...payload, expected_version: version, reason: reason.trim() })
      }
      if (generation !== epoch.current) return
      setMode(null); setAttempt(n => n + 1); onChange(); setNotice('Payroll configuration saved. The updated dates and rules are now in use.')
    } catch (cause) { if (generation === epoch.current) {
      const kind = writeFailure(cause)
      setError(cause instanceof Error ? cause.message : 'Save outcome is not confirmed.')
      setFields(responseFields(cause)); setReview(kind === 'rejected' ? null : kind); setReviewData(null)
      if (kind === 'rejected') pending.current = null
    } }
    finally { if (generation === epoch.current) setBusy(false) }
  }
  const clearField = (name: string) => setFields(previous => { const next = { ...previous }; delete next[name]; return next })
  const updateCycle = <K extends keyof CycleValues>(key: K, value: CycleValues[K]) => { clearField(key); setCycle(previous => previous && ({ ...previous, [key]: value })) }
  const reloadForReview = async () => {
    if (busy) return
    const generation = epoch.current
    setBusy(true); setError(''); setReviewData(null)
    try {
      const id = pending.current?.id ?? (mode === 'settings' ? identity?.operations_team_id : cycle?.id)
      if (!id) throw new Error('The configuration identity is unavailable. Check your access before continuing.')
      const [settings, cycles, entries] = await Promise.all([getPayrollSettings(), getPayrollCycles(), getPayrollHistory(id)])
      if (generation !== epoch.current) return
      const latestVersion = mode === 'settings' ? settings.version : cycles.find(item => item.id === id)?.version ?? 0
      if (entries.some(entry => Number(entry.after_values.version) > latestVersion)) throw new Error('The configuration changed while loading. Reload it again; your draft is kept.')
      setData({ settings, cycles }); setReviewData({ settings, cycles, history: entries })
    } catch (cause) { if (generation === epoch.current) setError(cause instanceof Error ? cause.message : 'Could not load saved configuration. Your draft is still kept.') }
    finally { if (generation === epoch.current) setBusy(false) }
  }
  const reviewedSaved = reviewData && (mode === 'settings' ? reviewData.settings : reviewData.cycles.find(item => item.id === cycle?.id))
  const matched = !!(pending.current && reviewData && (reviewedSaved && valuesMatch({ ...reviewedSaved }, pending.current.values) || reviewData.history.some(entry => entry.actor_user_id === identity?.user.id && Number(entry.after_values.version) > pending.current!.version && entry.reason === pending.current!.reason && valuesMatch(entry.after_values, pending.current!.values))))
  const canResume = supervisor && review !== 'authorization' && !!reviewData && (mode === 'settings' || !!reviewedSaved || cycle?.version === 0)
  const resumeDraft = () => {
    if (!reviewData || !canResume || matched) return
    setSettingsVersion(reviewData.settings.version)
    if (mode === 'cycle') setCycle(previous => previous && ({ ...previous, version: reviewData.cycles.find(item => item.id === previous.id)?.version ?? 0 }))
    setReview(null); setReviewData(null); setFields({}); setError(''); pending.current = null
  }
  const current = currentCycle(data?.cycles ?? [], today)
  const cycles = data?.cycles ?? []
  const statusFor = (item: Cycle) => !item.active ? 'inactive' : item.pay_date < today ? 'past' : 'active'
  const cycleCounts = { active: cycles.filter(c => statusFor(c) === 'active').length, past: cycles.filter(c => statusFor(c) === 'past').length, inactive: cycles.filter(c => statusFor(c) === 'inactive').length }
  const shown = cycles.filter(c => statusFor(c) === cycleFilter && `${c.label} ${c.period_start} ${c.period_end}`.toLocaleLowerCase().includes(cycleSearch.trim().toLocaleLowerCase()))
    .sort((a, b) => cycleFilter === 'past' ? b.cutoff.localeCompare(a.cutoff) : a.cutoff.localeCompare(b.cutoff))
  const historyLabel = historyId === identity?.operations_team_id ? 'Reminder settings' : data?.cycles.find(c => c.id === historyId)?.label ?? 'Selected cycle'
  const editorTitle = mode === 'settings' ? 'Reminder settings' : cycle?.version ? 'Edit payroll cycle' : 'Add payroll cycle'
  const canEdit = supervisor && !loading && !loadError
  return <div className="page management-page payroll-calendar payroll-redesign">
    <header className="management-heading payroll-heading"><div><span className="payroll-eyebrow">OPERATIONS</span><div className="payroll-title"><h1>Payroll calendar</h1><HelpPopover title="About Payroll"><p>Manage payroll calendar dates and team reminder rules here. Select a payroll cycle on each Case to apply its dates.</p><p>Dates passing do not mark Cases as Paid or Reconciled.</p></HelpPopover></div><p>Pay cycles, deadlines and reminder rules.</p></div><div className="payroll-heading-actions"><span className="payroll-today"><Icon name="calendar" size={16} />{formatDate(now.toISOString())}</span><button type="button" className="button payroll-refresh" aria-label="Refresh payroll" disabled={loading} onClick={() => setAttempt(n => n + 1)}><span className={loading ? 'payroll-refreshing-icon' : ''}><Icon name="refresh" size={16} /></span><span>{loading ? 'Refreshing…' : 'Refresh'}</span></button></div></header>
    {notice && <div className="payroll-save-notice" role="status"><AnimatedCheck size={34} animate /><span>{notice}</span><button type="button" className="button icon-only" aria-label="Dismiss saved confirmation" onClick={() => setNotice('')}><Icon name="close" size={16} /></button></div>}
    {loadError && <div className="state-panel" role="alert"><h2>Payroll unavailable</h2><p>{loadError}</p><button className="button" onClick={() => setAttempt(n => n + 1)}>Retry payroll</button></div>}
    {loading && !data && <div className="payroll-loading" role="status"><span className="sr-only">Loading payroll calendar…</span><i aria-hidden="true" /><i aria-hidden="true" /></div>}
    {data && <>
      <PayrollOverview cycle={current} settings={data.settings} now={now} editable={!!canEdit}
        onEdit={() => current && start('cycle', current)} onCreate={supervisor ? () => start('cycle') : undefined}
        onPast={cycleCounts.past ? () => { setCycleFilter('past'); setCycleSearch(''); setTab('cycles') } : undefined}
        onSource={() => current && setSourceDetails({ label: current.label, content: current.source })} />
      <div className="payroll-nav-track" data-section={tab}><SectionTabs id={tabsId} label="Payroll sections" items={[
        { value: 'cycles', label: <><Icon name="calendar" size={16} />Payroll cycles</> },
        { value: 'reminders', label: <><Icon name="bell" size={16} />Reminder rules</> },
        { value: 'history', label: <><Icon name="history" size={16} />Update history</> },
      ]} value={tab} onChange={setTab} className="payroll-section-tabs" /></div>
      <section className="payroll-panel" hidden={tab !== 'cycles'} role="tabpanel" id={`${tabsId}-panel-cycles`} aria-labelledby={`${tabsId}-tab-cycles`} tabIndex={0}>
        <header className="payroll-panel-heading"><div><h2>Payroll cycles</h2><span>{cycles.length} {cycles.length === 1 ? 'cycle' : 'cycles'} in the calendar</span></div>{supervisor && <button type="button" className="button primary" disabled={!canEdit} onClick={() => start('cycle')}><Icon name="plus" size={16} />Add payroll cycle</button>}</header>
        <div className="payroll-list-toolbar">
          <FilterSelect label="Cycle status" value={cycleFilter} onChange={value => setCycleFilter(value as typeof cycleFilter)} options={[
            { value: 'active', label: 'Current & upcoming', description: `${cycleCounts.active} cycles` },
            { value: 'past', label: 'Past cycles', description: `${cycleCounts.past} cycles` },
            { value: 'inactive', label: 'Inactive', description: `${cycleCounts.inactive} cycles` },
          ]} />
          <label className="payroll-search"><Icon name="search" size={17} /><span className="sr-only">Search payroll cycles</span><input type="search" value={cycleSearch} placeholder="Search cycle name or period…" onChange={event => setCycleSearch(event.target.value)} /></label>
          <span className="payroll-list-count" role="status">{shown.length} {shown.length === 1 ? 'cycle' : 'cycles'}</span>
        </div>
        {shown.length ? <div className="payroll-cycle-grid" key={cycleFilter}><table><caption className="sr-only">Payroll cycles, period dates, payroll cutoff and pay date</caption><thead><tr><th scope="col">Cycle</th><th scope="col">Pay period</th><th scope="col">Payroll cutoff</th><th scope="col">Pay date</th><th scope="col">Actions</th></tr></thead><tbody>
          {shown.map((item, index) => <tr key={item.id} className={item.id === current?.id ? 'is-current' : ''} style={{ '--payroll-row-delay': `${Math.min(index, 7) * 35}ms` } as CSSProperties}>
            <th scope="row"><strong>{item.label}</strong><span className={`payroll-cycle-state is-${statusFor(item)}`}>{cycleState(item, today, current?.id)}</span></th>
            <td data-label="Pay period"><span className="payroll-period-dates"><span>{formatDate(item.period_start)}</span><span><span aria-hidden="true">→ </span><span className="sr-only">to </span>{formatDate(item.period_end)}</span></span></td>
            <td data-label="Payroll cutoff"><span className="payroll-table-date">{formatDeadline(item.cutoff)}</span></td>
            <td data-label="Pay date"><strong className="payroll-table-date">{formatDate(item.pay_date)}</strong></td>
            <td className="payroll-row-actions"><div role="group" aria-label={`Actions for ${item.label}`}><a className="payroll-open-cases" href={`/?view=workspace&cycle=${encodeURIComponent(item.id)}&show=all&page=1`}>View cases<Icon name="arrow" size={14} /></a><div className="payroll-row-tools"><button type="button" disabled={!item.source} onClick={() => setSourceDetails({ label: item.label, content: item.source })} aria-label={`Source: ${item.label}`} title="View calendar source"><Icon name="file" size={17} /></button>{supervisor && <button type="button" disabled={!canEdit} onClick={() => start('cycle', item)} aria-label={`Edit ${item.label}`} title="Edit cycle"><Icon name="settings" size={17} /></button>}<button type="button" onClick={() => showHistory(item.id)} aria-label={`History: ${item.label}`} title="View update history"><Icon name="history" size={17} /></button></div></div></td>
          </tr>)}
        </tbody></table></div> : <div className="payroll-empty-state"><Icon name={cycleSearch ? 'search' : 'calendar'} size={28} /><h3>{cycleSearch ? 'No matching cycles' : `No ${cycleFilter === 'active' ? 'current or upcoming' : cycleFilter} cycles`}</h3><p>{cycleSearch ? 'Try another cycle name or period.' : cycleFilter === 'active' ? 'Choose Past cycles to see earlier dates.' : 'Cycles in this group will appear here.'}</p>{cycleSearch && <button type="button" className="button" onClick={() => setCycleSearch('')}>Clear search</button>}</div>}
      </section>
      <section className="payroll-panel" hidden={tab !== 'reminders'} role="tabpanel" id={`${tabsId}-panel-reminders`} aria-labelledby={`${tabsId}-tab-reminders`} tabIndex={0}>
        <header className="payroll-panel-heading"><div><h2>Team reminders</h2><span>Applied to the cycle selected on each Case</span></div>{supervisor && <button type="button" className="button primary" disabled={!canEdit} onClick={() => start('settings')}><Icon name="settings" size={16} />Edit reminder settings</button>}</header>
        <div className="payroll-rule-grid">
          <article className="payroll-rule-card"><header><span className="payroll-rule-icon"><Icon name="bell" size={20} /></span><h3>Advance reminder</h3><HelpPopover title="About advance reminders"><p>Calendar days include weekends and public holidays. Leave this setting blank for unconfigured; use 0 to begin at the cutoff time.</p></HelpPopover></header><span className={`payroll-rule-state${data.settings.warning_days !== null ? ' is-configured' : ''}`}>{data.settings.warning_days === null ? 'Not configured' : 'Configured'}</span>
            <div className="payroll-rule-value">{data.settings.warning_days === null ? <strong>Not set</strong> : data.settings.warning_days === 0 ? <strong>At the cutoff time</strong> : <><strong>{data.settings.warning_days}<small>days</small></strong><span>before the payroll cutoff</span></>}</div>
            <p className="payroll-contact">Escalation contact · {data.settings.escalation_contact || 'Not configured'}</p>
            {current && data.settings.warning_days !== null && <div className="payroll-rule-next"><span>For {current.label}</span><strong>{formatDeadline(calendarOffset(current.cutoff, -data.settings.warning_days))}</strong></div>}
          </article>
          <article className="payroll-rule-card"><header><span className="payroll-rule-icon"><Icon name="clock" size={20} /></span><h3>Special deadline</h3><HelpPopover title="About the special deadline"><p>An additional team deadline with a label and a source. Supply all three fields together, or clear all three to remove it.</p></HelpPopover></header><span className={`payroll-rule-state${data.settings.special_deadline ? ' is-configured' : ''}`}>{data.settings.special_deadline ? 'Configured' : 'Not configured'}</span>
            <div className="payroll-rule-value">{data.settings.special_deadline ? <><strong className="is-date">{formatDeadline(data.settings.special_deadline)}</strong><span>{data.settings.special_label}</span></> : <strong>Not set</strong>}</div>
            {data.settings.special_source && <button type="button" className="payroll-rule-source" onClick={() => setSourceDetails({ label: data.settings.special_label || 'Special deadline', content: data.settings.special_source! })}><Icon name="file" size={15} />View deadline source<Icon name="arrow" size={14} /></button>}
          </article>
        </div>
        <footer className="payroll-rules-footer">{!supervisor && <span><Icon name="lock" size={14} />Supervisor access required to edit</span>}{identity?.operations_team_id && <button type="button" className="button" onClick={() => showHistory(identity.operations_team_id!)}><Icon name="history" size={16} />Settings history</button>}</footer>
      </section>
      <section className="payroll-panel" hidden={tab !== 'history'} role="tabpanel" id={`${tabsId}-panel-history`} aria-labelledby={`${tabsId}-tab-history`} tabIndex={0}>
        <header className="payroll-panel-heading"><div><h2>Update history</h2><span>Saved configuration changes</span></div><FilterSelect label="History for" value={historyId} onChange={value => { setHistoryId(value); setHistoryOffset(0) }} options={[{ value: identity?.operations_team_id ?? '', label: 'Reminder settings', description: 'Team reminder rules' }, ...cycles.map(item => ({ value: item.id, label: item.label, description: item.active ? 'Payroll cycle' : 'Inactive payroll cycle' }))]} /></header>
        <div className="payroll-history-context"><span><Icon name="history" size={15} />{historyLabel}</span>{!historyLoading && !historyError && <small>{history.length} {history.length === 1 ? 'update' : 'updates'} on this page</small>}</div>
        {historyLoading ? <div className="payroll-history-loading" role="status"><span className="mini-spinner" />Loading history…</div> : historyError ? <div className="payroll-inline-error" role="alert"><span aria-hidden="true">⚠️</span><p>{historyError}</p><button type="button" className="button" onClick={() => setAttempt(n => n + 1)}>Retry history</button></div> : <>
          {history.length ? <PayrollHistoryList key={`${historyId}:${historyOffset}`} entries={history} /> : <div className="payroll-empty-state"><Icon name="history" size={28} /><h3>No updates recorded</h3><p>No configuration changes for {historyLabel} on this page.</p></div>}
          {(historyOffset > 0 || history.length >= 100) && <div className="payroll-history-pagination"><button type="button" className="button" disabled={!historyOffset} onClick={() => setHistoryOffset(n => Math.max(0, n - 100))}>Newer updates</button><button type="button" className="button" disabled={history.length < 100} onClick={() => setHistoryOffset(n => n + 100)}>Older updates</button></div>}
        </>}
      </section>
    </>}
    {sourceDetails && <ResponsiveDialog open title="Source details" onClose={() => setSourceDetails(null)} footer={<button type="button" className="button primary" onClick={() => setSourceDetails(null)}>Done</button>}><div className="payroll-source-content"><span className="payroll-eyebrow">SOURCE FOR</span><h3>{sourceDetails.label}</h3><div><NoteContent value={sourceDetails.content} format="markdown" /></div></div></ResponsiveDialog>}
    {mode && <ResponsiveDialog open title={editorTitle} onClose={close} wide footer={discard ? <div className="payroll-discard" role="alert"><p><span aria-hidden="true">⚠️ </span>Discard your unsaved configuration changes?</p><div><button className="button" type="button" onClick={() => setDiscard(false)}>Keep editing</button><button className="button" type="button" onClick={() => { setMode(null); setDiscard(false) }}>Discard changes</button></div></div> : <div className="payroll-dialog-actions"><span>{dirty ? 'Unsaved changes' : mode === 'cycle' && !cycle?.version ? 'New payroll cycle' : 'Saved configuration'}</span><button className="button" type="button" disabled={busy} onClick={close}>Cancel</button><button className="button primary" type="submit" form={`${tabsId}-payroll-form`} disabled={busy || !!review || !supervisor}>{busy ? <><span className="mini-spinner" />Saving…</> : <><Icon name="check" size={16} />Save {mode === 'settings' ? 'reminders' : 'cycle'}</>}</button></div>}>
      <form id={`${tabsId}-payroll-form`} noValidate onSubmit={save} aria-label={mode === 'settings' ? 'Reminder settings' : 'Payroll cycle'} className="coordination management-form payroll-editor-form">
        {error && <div className="payroll-form-error" role="alert"><span aria-hidden="true">⚠️</span><p>{error}</p></div>}
        {review && <div className="payroll-form-review" role="alert"><p>{review === 'authorization' ? 'Your access changed. The draft is kept; check your access before making another change.' : 'Check the saved configuration and history before another change. Your draft is kept.'}</p><button type="button" className="button" disabled={busy} onClick={reloadForReview}>Reload configuration for review</button></div>}
        {reviewData && <DraftReview rows={(mode === 'settings' ? [['warning_days', 'Advance reminder'], ['escalation_contact', 'Escalation contact'], ['special_deadline', 'Special deadline'], ['special_label', 'Deadline label'], ['special_source', 'Deadline source']] : [['label', 'Cycle label'], ['period_start', 'Period start'], ['period_end', 'Period end'], ['cutoff', 'Payroll cutoff'], ['pay_date', 'Pay date'], ['source', 'Calendar source'], ['active', 'Active cycle']]).map(([key, label]) => {
          const display = (value: unknown) => value == null ? 'Not configured' : typeof value === 'boolean' ? value ? 'Yes' : 'No' : ['cutoff', 'special_deadline'].includes(key) ? formatDeadline(String(value), editZone) : String(value)
          return { label, saved: reviewedSaved ? display(({ ...reviewedSaved } as Record<string, unknown>)[key]) : 'Not found', draft: display(pending.current?.values[key]) }
        })} matched={matched} canResume={canResume} onResume={resumeDraft} onClose={() => { setMode(null); setReview(null); setReviewData(null); pending.current = null }} busy={busy} historyCount={reviewData.history.length} />}
        <fieldset disabled={busy || !!review || !supervisor}><legend className="sr-only">{mode === 'settings' ? 'Reminder settings' : 'Payroll cycle'}</legend>
          {mode === 'settings' ? <>
            <section className="payroll-form-section"><h3><span>1</span>Advance reminder</h3><div className="payroll-reminder-input"><div className="field"><FieldLabel htmlFor={`${tabsId}-reminder-days`} label="Calendar days before cutoff" help="Weekends and public holidays count. Leave blank for unconfigured; use 0 for the cutoff time." /><input id={`${tabsId}-reminder-days`} type="number" min={0} max={365} step={1} placeholder="Not configured" value={days} onChange={e => { setDays(e.target.value); clearField('warning_days') }} {...fieldErrorProps('payroll', 'warning_days', fields)} /><FieldError prefix="payroll" name="warning_days" errors={fields} /></div><span className="payroll-reminder-input-caption">0–365 days</span></div>
              <label>Escalation contact (optional)<input maxLength={200} value={contact} onChange={event => { setContact(event.target.value); clearField('escalation_contact') }} placeholder="Team, shared mailbox or contact name" {...fieldErrorProps('payroll', 'escalation_contact', fields)} /></label>
              <FieldError prefix="payroll" name="escalation_contact" errors={fields} />
            </section>
            <section className="payroll-form-section"><h3><span>2</span>Special deadline<small>Optional</small></h3><div className="payroll-form-grid"><div className="field"><FieldLabel htmlFor={`${tabsId}-special-deadline`} label="Deadline" help="Supply the deadline, label and source together. Clear all three to remove this deadline." /><input id={`${tabsId}-special-deadline`} type="datetime-local" lang="en-GB" step={60} value={special.date} onChange={e => { setSpecial({ ...special, date: e.target.value }); clearField('special_deadline') }} {...fieldErrorProps('payroll', 'special_deadline', fields, 'payroll-input-zone')} /><FieldError prefix="payroll" name="special_deadline" errors={fields} /></div>
            <div><label>Deadline label<input maxLength={120} value={special.label} placeholder="Name this deadline" onChange={e => { setSpecial({ ...special, label: e.target.value }); clearField('special_label') }} {...fieldErrorProps('payroll', 'special_label', fields)} /></label><FieldError prefix="payroll" name="special_label" errors={fields} /></div></div>
            <TimeInputZoneHint id="payroll-input-zone" value={special.date} zone={editZone} />
            <NoteField label="Special deadline source" value={special.source} onChange={value => { setSpecial({ ...special, source: value }); clearField('special_source') }} required={!!special.date || !!special.label.trim()} disabled={busy || !!review || !supervisor} maxLength={500} error={fields.special_source} placeholder="Where was this deadline confirmed?" /></section>
          </> : cycle && <>
            <section className="payroll-form-section"><h3><span>1</span>Cycle details</h3><label>Cycle label<input required maxLength={120} value={cycle.label} placeholder="e.g. November teaching payroll" onChange={e => updateCycle('label', e.target.value)} {...fieldErrorProps('payroll', 'label', fields)} /></label><FieldError prefix="payroll" name="label" errors={fields} />
            <label className="payroll-active-control"><span><strong>Active cycle</strong><small>Available when choosing a Case’s payroll cycle</small></span><input type="checkbox" role="switch" aria-label="Active cycle" checked={cycle.active} onChange={e => updateCycle('active', e.target.checked)} /><span className="payroll-switch-track" aria-hidden="true" /></label></section>
            <section className="payroll-form-section"><h3><span>2</span>Schedule</h3><div className="payroll-form-grid">{([['period_start', 'Period start'], ['period_end', 'Period end'], ['cutoff', 'Payroll cutoff'], ['pay_date', 'Pay date']] as const).map(([key, label]) => <div key={key}><label>{label}<input required type={key === 'cutoff' ? 'datetime-local' : 'date'} lang="en-GB" step={key === 'cutoff' ? 60 : undefined} value={cycle[key]} onChange={e => updateCycle(key, e.target.value)} {...fieldErrorProps('payroll', key, fields, key === 'cutoff' ? 'payroll-input-zone' : undefined)} /></label><FieldError prefix="payroll" name={key} errors={fields} /></div>)}</div>
            <TimeInputZoneHint id="payroll-input-zone" value={cycle.cutoff} zone={editZone} /></section>
          </>}
          <section className="payroll-form-section"><h3><span>3</span>{mode === 'cycle' ? 'Source & reason' : 'Reason for this change'}</h3><div className={`payroll-form-notes${mode === 'settings' ? ' is-single' : ''}`}>
            {mode === 'cycle' && cycle && <NoteField label="Calendar source" value={cycle.source} onChange={value => updateCycle('source', value)} required disabled={busy || !!review || !supervisor} maxLength={500} error={fields.source} placeholder="Approved calendar or payroll correspondence reference" />}
            <NoteField label="Configuration change reason" value={reason} onChange={value => { setReason(value); clearField('reason') }} required disabled={busy || !!review || !supervisor} error={fields.reason} />
          </div></section>
        </fieldset>
      </form>
    </ResponsiveDialog>}
  </div>
}
