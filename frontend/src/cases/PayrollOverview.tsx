import type { Cycle, PayrollSettings } from '../api/payroll.ts'
import { deadlineCalendarDay, viewerTimeZone } from '../dateTime.ts'
import { formatDate, formatDeadline } from '../ui/display.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import Icon from '../ui/Icon.tsx'
import { calendarOffset } from './payrollView.ts'

export default function PayrollOverview({ cycle, settings, now, editable, onEdit, onCreate, onPast, onSource }: {
  cycle?: Cycle; settings: PayrollSettings; now: Date; editable: boolean
  onEdit: () => void; onCreate?: () => void; onPast?: () => void; onSource: () => void
}) {
  const zone = viewerTimeZone()
  const today = deadlineCalendarDay(now.toISOString(), zone)
  if (!cycle) return <section className="payroll-overview is-empty" aria-label="Current payroll cycle">
    <span className="payroll-empty-icon"><Icon name="calendar" size={28} /></span>
    <div><span className="payroll-eyebrow">CURRENT CYCLE</span><h2>No upcoming active cycle</h2><p>{onCreate ? 'Add the next payroll cycle to see its cutoff and pay date here.' : 'The next active payroll cycle will appear here.'}</p></div>
    <div className="payroll-overview-actions">{onPast && <button type="button" className="button" onClick={onPast}>View past cycles<Icon name="arrow" size={16} /></button>}{onCreate && <button type="button" className="button primary" disabled={!editable} onClick={onCreate}><Icon name="plus" size={16} />Add cycle</button>}</div>
  </section>

  const milestones = [
    { label: 'Period starts', date: cycle.period_start },
    { label: 'Reminder begins', date: settings.warning_days === null ? null : calendarOffset(cycle.cutoff, -settings.warning_days) },
    { label: 'Payroll cutoff', date: cycle.cutoff },
    { label: 'Pay date', date: cycle.pay_date },
  ]
  return <section className="payroll-overview" aria-label="Current payroll cycle">
    <header className="payroll-overview-heading"><div><div className="payroll-overview-label"><span className="payroll-eyebrow">CURRENT CYCLE</span><HelpPopover title="About these dates"><p>These are calendar milestones. A date passing does not mean a Case has been paid or reconciled. Reminders use calendar days, including weekends and public holidays.</p></HelpPopover></div><h2>{cycle.label}</h2><p>{formatDate(cycle.period_start)} – {formatDate(cycle.period_end)}</p></div>
      <div className="payroll-overview-actions"><a className="button" href={`/?view=workspace&cycle=${encodeURIComponent(cycle.id)}&show=all&page=1`}>View cycle cases<Icon name="arrow" size={16} /></a>{onCreate && <button type="button" className="button icon-only" disabled={!editable} onClick={onEdit} aria-label={`Edit current cycle: ${cycle.label}`} title="Edit current cycle"><Icon name="settings" size={18} /></button>}</div>
    </header>
    <ol className="payroll-milestones" aria-label="Payroll milestones">
      {milestones.map((item, index) => {
        const day = item.date ? deadlineCalendarDay(item.date, zone) : null
        const state = !day ? 'unconfigured' : day === today ? 'today' : day < today ? 'past' : 'upcoming'
        return <li key={item.label} className={`is-${state}`}>
          <div className="payroll-milestone-track"><span aria-hidden="true">{index + 1}</span><i aria-hidden="true" /><Icon name="chevron" size={14} /></div>
          <span className="payroll-milestone-label">{item.label}{!item.date && <HelpPopover title="Reminder not configured"><p>Set an advance reminder in Reminder rules to show when this cycle’s reminder begins.</p></HelpPopover>}</span>
          <strong>{item.date ? formatDeadline(item.date) : 'Not configured'}</strong>
          <small>{state === 'today' ? 'Today' : state === 'past' ? 'Date passed' : state === 'upcoming' ? 'Upcoming' : 'Optional reminder'}</small>
        </li>
      })}
    </ol>
    <footer className="payroll-overview-footer"><button type="button" onClick={onSource}><Icon name="file" size={15} />Calendar source<Icon name="chevron" size={14} /></button></footer>
  </section>
}
