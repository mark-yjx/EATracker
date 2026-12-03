import { useEffect, useState } from 'react'
import { formatDateTimeSeconds } from '../dateTime.ts'

export function elapsedLabel(value: string, now: number): string {
  const milliseconds = Date.parse(value)
  if (!Number.isFinite(milliseconds)) return 'Time unavailable'
  if (milliseconds > now + 5000) return 'Clock differs'
  const seconds = Math.max(0, Math.floor((now - milliseconds) / 1000))
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60, remainder = seconds % 60
  return `${hours ? `${hours}h ${String(minutes).padStart(2, '0')}m ` : minutes ? `${minutes}m ` : ''}${String(remainder).padStart(minutes || hours ? 2 : 1, '0')}s ago`
}

/** Data age, not time since rendering. Tick locally; only a new server value resets it. */
export default function Freshness({ value }: { value: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, [])
  const date = new Date(value)
  const valid = Number.isFinite(date.getTime())
  const label = elapsedLabel(value, now)
  const exact = valid ? formatDateTimeSeconds(value) : 'Timestamp unavailable'
  return <details className="data-freshness"><summary title={exact}><span aria-hidden="true" className={`freshness-dot ${!valid || now - date.getTime() > 120_000 ? 'is-stale' : ''}`} />Updated <time dateTime={valid ? value : undefined}>{label}</time></summary><div>{exact}</div></details>
}
