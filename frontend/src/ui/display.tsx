export { lifecycleStages } from '../cases/lifecycle.ts'

export { formatDeadline, formatDate, formatTime, formatTimeSeconds, formatDateTime, formatDateTimeSeconds, formatDay } from '../dateTime.ts'

export function humanLabel(value: string) {
  const text = value.replace(/[_.]/g, ' ').replace(/\s+/g, ' ').trim()
  return text ? text[0].toUpperCase() + text.slice(1) : text
}

export function StageBadge({ stage }: { stage: string }) {
  const tone = ['Paid', 'Reconciled'].includes(stage) ? 'success' : stage === 'Requested' ? 'neutral' : 'info'
  return <span className={`badge ${tone}`}><span className="badge-dot" />{stage}</span>
}
