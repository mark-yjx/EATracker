import { useEffect, useState } from 'react'
import { timeZoneLabel, viewerTimeZone } from '../dateTime.ts'
import Icon from './Icon.tsx'

/** One quiet, visible timezone reference for every timestamp and date/time input.
 * `compact` shows only the UTC offset (narrow screens); the full name stays in the title and for screen readers. */
export default function TimeZoneNotice({ compact = false }: { compact?: boolean }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const update = () => setNow(new Date())
    const timer = setInterval(update, 60_000)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => { clearInterval(timer); window.removeEventListener('focus', update); document.removeEventListener('visibilitychange', update) }
  }, [])
  const zone = viewerTimeZone()
  const label = timeZoneLabel(now, zone)
  if (compact) return <span className="time-zone-notice is-compact" title={`Times in ${label}`}><Icon name="clock" size={14} /><span aria-hidden="true">{label.match(/\((UTC[^)]*)\)/)?.[1] ?? zone}</span><span className="sr-only">Times in {label}</span></span>
  return <span className="time-zone-notice" title={zone}><Icon name="clock" size={14} />Times in {label}</span>
}
