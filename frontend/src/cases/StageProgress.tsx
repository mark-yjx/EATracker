import { useEffect, useRef, useState } from 'react'
import Icon from '../ui/Icon.tsx'
import { blockerSummary, lifecycleStages, stageProgress, type NextStep } from './lifecycle.ts'
import './stage-progress.css'
import { stageColors, stageStyle } from './stageStyle.ts'
import type { CSSProperties } from 'react'
import './stage-style.css'

const stateText = { complete: 'completed', current: 'current stage', upcoming: 'not started' } as const

/** Remembers the previous value and reports a change only after the first render, so animation follows real updates. */
function useChanged<T>(value: T): T | undefined {
  const previous = useRef(value)
  const [changedFrom, setChangedFrom] = useState<T | undefined>(undefined)
  useEffect(() => {
    if (previous.current !== value) setChangedFrom(previous.current)
    previous.current = value
  }, [value])
  return changedFrom
}

// "Next:" always means the Case's current next action (as in Needs attention). The
// lifecycle hint names the stage instead, so one Case never shows two different "Next" items.
function nextText(next: NextStep, nextAction?: string | null) {
  if (nextAction) return `Next: ${nextAction}`
  return next.kind === 'action' ? `Next stage: ${next.target}` : next.label
}

export function StageProgress({ stage, allowedNext = [], variant, owner, showNext = true, showLabel = true, nextAction }: {
  stage: string; allowedNext?: readonly string[]; variant: 'compact' | 'full'; owner?: string; showNext?: boolean
  /** Compact only: false draws just the track, for places that already name the stage in text. */
  showLabel?: boolean
  /** The Case's current next action; shown instead of the stage hint when there is one. */
  nextAction?: string | null
}) {
  const progress = stageProgress(stage, allowedNext)
  const changedFrom = useChanged(progress.index)
  // The newly reached node is emphasised once; the class is removed when its animation ends.
  const [arriving, setArriving] = useState<number | null>(null)
  useEffect(() => { if (changedFrom !== undefined) setArriving(progress.index) }, [changedFrom, progress.index])
  const position = progress.known ? `Stage ${progress.index + 1} of ${lifecycleStages.length}` : 'Stage not recognised'
  const direction = changedFrom !== undefined && changedFrom > progress.index ? 'is-back' : ''

  const tone = stageStyle(stage)
  if (variant === 'compact') return <div style={stageColors(stage) as CSSProperties} className={`stage-progress stage-tone ${tone.className} is-compact ${progress.complete ? 'is-complete' : ''} ${progress.known ? '' : 'is-unknown'} ${direction}`}>
    <span className="sp-bar" aria-hidden="true">{progress.steps.map((step, index) =>
      <span key={step.stage} className={`sp-seg is-${step.state} ${arriving === index ? 'is-arriving' : ''}`} onAnimationEnd={() => setArriving(null)}><i /></span>)}</span>
    {showLabel && <span className="sp-text"><span className="sr-only">{position}: </span><strong>{progress.known ? stage : `Unknown stage: ${stage}`}</strong>
      {showNext && <span className="sp-next-inline">{nextText(progress.next, nextAction)}</span>}</span>}
  </div>

  return <div style={stageColors(stage) as CSSProperties} className={`stage-progress stage-tone ${tone.className} is-full ${progress.complete ? 'is-complete' : ''} ${progress.known ? '' : 'is-unknown'} ${direction}`}>
    <div className="sp-head">
      <p className="sp-current"><span className="sp-kicker">{progress.complete ? 'Status' : 'Current stage'}</span>
        <strong>{progress.complete ? 'Complete' : progress.known ? stage : 'Stage not recognised'}</strong>
        {!progress.known && <span className="sp-raw">Reported as “{stage}”</span>}</p>
      {progress.known && <span className="sp-position">{position}</span>}
    </div>
    <ol className="sp-steps" aria-label="Lifecycle stages">{progress.steps.map((step, index) =>
      <li key={step.stage} className={`sp-step is-${step.state} ${arriving === index ? 'is-arriving' : ''}`} aria-current={step.state === 'current' ? 'step' : undefined}>
        <span className="sp-node" aria-hidden="true" onAnimationEnd={() => setArriving(null)}>{step.state === 'complete' ? <Icon name="check" size={13} /> : index + 1}</span>
        {index < progress.steps.length - 1 && <span className="sp-rail" aria-hidden="true"><i /></span>}
        <span className="sp-name">{step.stage}<span className="sr-only">, {stateText[step.state]}</span></span>
      </li>)}</ol>
    {showNext && <p className={`sp-next is-${progress.next.kind}`}>
      <Icon name={progress.next.kind === 'done' ? 'check' : progress.next.kind === 'unknown' ? 'warning' : progress.next.kind === 'waiting' ? 'clock' : 'arrow'} size={16} />
      <span><strong>{nextText(progress.next, nextAction)}</strong>{owner && <span className="sp-owner">Owner · {owner}</span>}</span>
    </p>}
  </div>
}

export function BlockerStatus({ isBlocked, blockers, variant = 'full' }: { isBlocked: boolean; blockers: readonly unknown[]; variant?: 'compact' | 'full' }) {
  const summary = blockerSummary(isBlocked, blockers)
  const changedFrom = useChanged(summary.count)
  const [flash, setFlash] = useState(false)
  useEffect(() => { if (changedFrom !== undefined) setFlash(true) }, [changedFrom, summary.count])
  // Green only when the case has just become clear; any other change to the count is an amber cue.
  const className = `blocker-status is-${variant} ${summary.count ? 'is-blocked' : 'is-clear'} ${flash ? (summary.count ? 'is-added' : 'is-cleared') : ''}`
  if (!summary.count) return <span className={className} onAnimationEnd={() => setFlash(false)}><Icon name="check" size={15} />No blockers</span>
  if (variant === 'compact') return <span className={className} onAnimationEnd={() => setFlash(false)} title={summary.first ?? undefined}>
    <Icon name="warning" size={15} /><span>{summary.count === 1 ? '1 blocker' : `${summary.count} blockers`}</span>
    {summary.first && <span className="blocker-reason">{summary.first}</span>}
  </span>
  return <span className={className} onAnimationEnd={() => setFlash(false)}>
    <Icon name="warning" size={16} />
    <span><strong>Blocked{summary.count > 1 ? ` · ${summary.count} open` : ''}</strong>
      <span className="blocker-reason">{summary.first ?? 'Reason not recorded'}</span>
      {summary.more > 0 && <span className="blocker-more">+{summary.more} more in Workflow</span>}</span>
  </span>
}
