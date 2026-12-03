import { useRef, useState } from 'react'
import ReconciliationPanel from './ReconciliationPanel.tsx'
import InvestigationPanel from './InvestigationPanel.tsx'
import type { InvestigationRecord, InvestigationSubmission } from './investigation.ts'
import { ApiError, NetworkError } from '../api/http.ts'
import { reviewScenarios, reviewState, type ReviewScenario } from './reviewFixtures.ts'
import '../prototype.css'
import '../live-ui.css'

function ReviewInvestigation({ editable, run }: { editable: boolean; run: { id: string; version: number } }) {
  const saved = useRef<InvestigationRecord>({ version: 1, entries: [] })
  const [mode, setMode] = useState('normal')
  const [instance, setInstance] = useState(0)
  const injected = useRef(false)
  const save = async (input: InvestigationSubmission) => {
    if (!injected.current && mode !== 'normal') {
      injected.current = true
      if (mode === 'conflict') {
        saved.current = { ...saved.current, version: saved.current.version + 1 }
        throw new ApiError(409, 'REVIEW_VERSION_CONFLICT', 'The investigation changed.', {}, undefined, {})
      }
      if (mode === 'denied') throw new ApiError(403, 'FORBIDDEN', 'Access changed.', {}, undefined, {})
    }
    if (input.expected_version !== saved.current.version && !saved.current.entries.some(entry => entry.submission_id === input.submission_id)) {
      throw new ApiError(409, 'REVIEW_VERSION_CONFLICT', 'The investigation changed.', {}, undefined, {})
    }
    if (!saved.current.entries.some(entry => entry.submission_id === input.submission_id)) {
      saved.current = { version: saved.current.version + 1, entries: [...saved.current.entries, {
        ...input, id: `SYNTHETIC-NOTE-${saved.current.version}`, actor_name: 'Synthetic Operations reviewer', recorded_at: new Date().toISOString(),
      }] }
    }
    if (mode === 'lost') throw new NetworkError()
    return structuredClone(saved.current)
  }
  return <>
    <div className="reconciliation-review-controls reconciliation-review-write">
      <label htmlFor="review-save-outcome">Preview save outcome</label>
      <select id="review-save-outcome" value={mode} onChange={event => {
        setMode(event.target.value); injected.current = false; saved.current = { version: 1, entries: [] }; setInstance(value => value + 1)
      }}><option value="normal">Normal response</option><option value="conflict">Concurrent update</option><option value="lost">Saved, response lost</option><option value="denied">Permission removed</option></select>
      <p>Preview entries stay in memory only. These controls simulate responses; they do not call a backend.</p>
    </div>
    <InvestigationPanel key={instance} initial={saved.current} run={run} canRecord={editable}
      onSave={save} onReload={async () => structuredClone(saved.current)} />
  </>
}

export default function ReconciliationReview() {
  const [scenario, setScenario] = useState<ReviewScenario>(() => {
    const requested = new URLSearchParams(window.location.search).get('scenario')
    return reviewScenarios.find(([key]) => key === requested)?.[0] ?? 'under'
  })
  const [width, setWidth] = useState('full')
  const [retried, setRetried] = useState(false)
  const [runIncrement, setRunIncrement] = useState(0)
  const state = reviewState(retried ? 'under' : scenario)
  if (state.kind === 'ready' || state.kind === 'stale') state.snapshot.run_version += runIncrement
  return <main className="live-ui reconciliation-review">
    <header className="reconciliation-review-header"><span className="reconciliation-review-brand">Operations</span><span>EA-44 · Design review</span></header>
    <div className="reconciliation-review-body">
      <div className="reconciliation-review-intro"><p className="reconciliation-eyebrow">SYNTHETIC-CASE-012 · Payment case</p><h1>Review the payment, with the evidence beside it.</h1>
        <p>This preview uses synthetic data. The first release compares Above EA supplements and records Operations follow-up. Final reconciliation and a future finance interface are deferred. No payment or case state is changed here.</p></div>
      <div className="reconciliation-review-controls">
        <label>Scenario<select value={scenario} onChange={event => { setScenario(event.target.value as ReviewScenario); setRetried(false) }}>
          {reviewScenarios.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select></label>
        <button className="button" type="button" onClick={() => setRunIncrement(value => value + 1)}>Simulate new comparison</button>
        <label>Panel width<select value={width} onChange={event => setWidth(event.target.value)}>
          <option value="full">Available width</option><option value="520">520 px workspace panel</option>
        </select></label>
        <p>Team design: Above EA basis, Actual − Expected, all nonzero differences shown. Matching and coverage rules still require business validation.</p>
      </div>
      <div className="reconciliation-review-panel" style={{ maxWidth: width === 'full' ? undefined : Number(width) }}>
        <ReconciliationPanel state={state} onRefresh={() => setRetried(true)} />
        {(state.kind === 'ready' || state.kind === 'stale') && <ReviewInvestigation key={scenario}
          editable={state.kind === 'ready'} run={{ id: state.snapshot.run_id, version: state.snapshot.run_version }} />}
      </div>
    </div>
  </main>
}
