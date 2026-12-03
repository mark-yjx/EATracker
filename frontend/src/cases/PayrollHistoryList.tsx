import type { CSSProperties } from 'react'
import type { PayrollHistory } from '../api/payroll.ts'
import { formatDate, formatDateTimeSeconds } from '../ui/display.tsx'
import Icon from '../ui/Icon.tsx'
import { NoteContent } from '../ui/RichNote.tsx'
import { configurationChanges } from './payrollView.ts'

function HistoryValue({ field, value }: { field: string; value: string }) {
  return ['source', 'special_source'].includes(field) ? <NoteContent value={value} format="markdown" /> : <span>{value}</span>
}

export default function PayrollHistoryList({ entries }: { entries: PayrollHistory[] }) {
  return <ol className="payroll-history-list">
    {entries.map((entry, index) => {
      const changes = configurationChanges(entry)
      const day = formatDate(entry.occurred_at)
      const newDay = index === 0 || formatDate(entries[index - 1].occurred_at) !== day
      return <li key={entry.id} style={{ '--payroll-row-delay': `${Math.min(index, 6) * 35}ms` } as CSSProperties}>
        {newDay && <h3 className="payroll-history-day">{day}</h3>}
        <article className="payroll-history-entry">
          <header><span className="payroll-history-icon" aria-hidden="true"><Icon name="history" size={17} /></span><div><h4>Configuration updated</h4><span>By <strong>{entry.actor_name}</strong></span></div><time dateTime={entry.occurred_at}>{formatDateTimeSeconds(entry.occurred_at)}</time></header>
          {changes.length ? <div className="payroll-change-table"><table><caption className="sr-only">Configuration changes recorded at {formatDateTimeSeconds(entry.occurred_at)}</caption><thead><tr><th scope="col">Field</th><th scope="col">Before</th><th scope="col">After</th></tr></thead><tbody>{changes.map(change => <tr key={change.key}><th scope="row">{change.label}</th><td data-label="Before"><HistoryValue field={change.key} value={change.before} /></td><td data-label="After"><HistoryValue field={change.key} value={change.after} /></td></tr>)}</tbody></table></div> : <p className="payroll-history-unchanged">Recorded with no field changes.</p>}
          {entry.reason && <div className="payroll-history-reason"><span>Reason</span><NoteContent value={entry.reason} format="markdown" /></div>}
          <details className="payroll-record-details"><summary>Record details<Icon name="chevron" size={14} /></summary><dl><div><dt>Record</dt><dd>{entry.id}</dd></div><div><dt>Version</dt><dd>{String(entry.before_values.version ?? '—')} → {String(entry.after_values.version ?? '—')}</dd></div></dl></details>
        </article>
      </li>
    })}
  </ol>
}
