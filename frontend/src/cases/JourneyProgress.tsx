import { useId, useState, type ReactNode } from 'react'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'
import Icon from '../ui/Icon.tsx'
import { journeyStageLabels } from './journey.ts'
import type { JourneyStage } from './JourneyStageRecord.tsx'
import './journey-progress.css'

export default function JourneyProgress({ stage, viewedStage, showingCurrent, onView, children }: {
  stage: string; viewedStage: JourneyStage | null; showingCurrent: boolean; onView: (stage: JourneyStage) => void; children: ReactNode
}) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const current = journeyStageLabels.findIndex(item => item.stage === stage)
  const finished = stage === 'Reconciled'
  return <aside className={`case-progress${expanded ? ' is-expanded' : ''}${finished ? ' is-complete' : ''}`} aria-label="Requested to Reconciled journey">
    <div className="case-progress-route">
      <div className="case-progress-heading">
        <h2>Case progress</h2>
        <span className="case-progress-summary">{finished ? <><AnimatedCheck size={18} />6 of 6 complete</> : current >= 0 ? <>Step {current + 1} of 6<span className="case-progress-current-name"> · {stage}</span></> : 'Stage unavailable'}</span>
        <button type="button" className="case-progress-toggle" aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? 'Hide steps' : 'View steps'}<Icon name="chevron" size={15} /></button>
      </div>
      <ol id={id} className="case-progress-list">{journeyStageLabels.map((item, index) => {
        const done = index < current || finished
        const active = index === current && !finished
        const viewing = viewedStage === item.stage
        return <li key={item.stage} className={`case-progress-item${done ? ' is-done' : active ? ' is-current' : ' is-upcoming'}${viewing ? ' is-viewing' : ''}`}>
          <button type="button" className="case-progress-button" disabled={index > current} title={index > current ? 'Available when this Case reaches this stage' : undefined}
            aria-label={`${index === current ? 'Continue' : 'View'} ${item.short} stage`} aria-current={index === current ? 'step' : undefined} aria-pressed={viewing || showingCurrent && index === current} onClick={() => onView(item.stage)}>
            <span className="case-progress-number" aria-hidden="true">{index + 1}</span>
            <span className="case-progress-copy"><strong>{item.stage}</strong><span className="case-progress-state">{viewing ? 'Viewing record' : done ? <><AnimatedCheck size={15} animate={index === 5} />Completed</> : active ? <><span className="case-progress-dot" />Current step</> : index === current + 1 ? 'Up next' : 'Upcoming'}</span></span>
          </button>
          {index < journeyStageLabels.length - 1 && <span className="case-progress-connector" aria-hidden="true"><span /><Icon name="chevron" size={12} /></span>}
        </li>
      })}</ol>
    </div>
    {children}
  </aside>
}
