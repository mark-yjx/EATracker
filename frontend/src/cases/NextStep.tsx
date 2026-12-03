import { moneyText, type Calculation } from '../api/calculations.ts'
import Icon, { type IconName } from '../ui/Icon.tsx'
import { formatDate } from '../ui/display.tsx'
import { validationLabels, type Next } from './lifecycle.ts'
import { stageColors, stageStyle } from './stageStyle.ts'
import type { CSSProperties } from 'react'

const toneIcon: Record<Next['tone'], IconName> = { action: 'arrow', attention: 'warning', done: 'check', waiting: 'clock' }

/** One recommendation and one button, decided from the case data. The latest result is summarised underneath. */
export default function NextStep({ next, latest, stale, busy, onAction }: {
  next: Next; latest: Calculation | null | undefined; stale: boolean; busy: boolean; onAction: () => void
}) {
  const validation = latest ? validationLabels[latest.validation.status] : undefined
  return <aside className={`next-step is-${next.tone}`} aria-label="Next step">
    <span className="next-kicker"><Icon name={toneIcon[next.tone]} size={14} />Next step</span>
    <p className="next-title">{next.title}</p>
    {next.detail && <p className="next-detail">{next.detail}</p>}
    {next.button && <button className={`button primary next-action ${next.target ? `stage-action stage-tone ${stageStyle(next.target).className}` : ''}`} style={next.target ? stageColors(next.target) as CSSProperties : undefined} type="button" disabled={busy} onClick={onAction}>{busy ? 'Working…' : next.button}</button>}
    {latest && <dl className="next-summary">
      <div><dt>Above EA</dt><dd>{moneyText(latest.amounts.above_ea)}</dd></div>
      <p>{stale ? <span className="is-stale">Out of date</span> : validation?.label}{` · ${formatDate(latest.calculated_at)}`}</p>
    </dl>}
  </aside>
}
