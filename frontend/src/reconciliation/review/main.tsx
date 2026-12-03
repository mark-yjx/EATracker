import { createRoot } from 'react-dom/client'
import { useRef, useState } from 'react'
import { createSyntheticWorkflow, sampleDetails } from '../workflowFixtures.ts'
import FieldComparisonPanel from '../FieldComparisonPanel.tsx'
import AllocationPanel from '../AllocationPanel.tsx'
import AustralianDateInput from '../../ui/AustralianDateInput.tsx'
import { formatDate, formatTimestamp } from '../../dateTime.ts'
import '../../prototype.css'
import '../../live-ui.css'

function Review() {
  const options = useRef({ actor: 'supervisor', loseNextReply: false, changeSource: false })
  const [services] = useState(() => createSyntheticWorkflow(options.current))
  const [actor, setActor] = useState('supervisor')
  const [date, setDate] = useState('2026-10-30')
  return <main style={{ maxWidth: 1200, margin: 'auto', padding: 20 }}><h1>Payment reconciliation · detail integration review</h1><p className="workflow-panel">Synthetic data and in-memory service only. No real approvals, allocations or payments. This development document is separate from 05's production navigation.</p>
    <section className="workflow-panel" aria-label="Review scenarios"><label>Actor <select value={actor} onChange={event => { setActor(event.target.value); options.current.actor = event.target.value }}><option value="supervisor">Independent Supervisor</option><option value="editor">Material editor</option><option value="submitter">Proposal submitter</option></select></label><div className="workflow-actions"><button className="button" onClick={() => { options.current.loseNextReply = true }}>Lose next confirmation reply</button><button className="button" onClick={() => { options.current.changeSource = true }}>Change source on next refresh</button></div></section>
    <FieldComparisonPanel value={sampleDetails()} caseId={1} />
    <AllocationPanel services={services} scope={`synthetic-review:${actor}`} actorId={actor} key={actor} showSourceReview={false} />
    <section className="workflow-panel"><h3>Australian calendar entry and timestamp context</h3><label>Business date (DD/MM/YYYY)<AustralianDateInput value={date} onChange={setDate} /></label><p>Interpreted date: {formatDate(date)}</p><p>{formatTimestamp('2026-10-30T04:00:00Z', 'Australia/Sydney')}</p><p>API value: {date}</p></section>
  </main>
}
if (import.meta.env.DEV) createRoot(document.getElementById('root')!).render(<Review />)
