import { useMemo, useRef, useState } from 'react'
import type { CaseAvailability, Phase2Services, ReviewConfiguration, ReviewEvaluation } from './contracts.ts'
import CaseAvailabilityPanel from './CaseAvailabilityPanel.tsx'
import ReviewDecisionPanel from './ReviewDecisionPanel.tsx'
import ReviewSettingsPanel from './ReviewSettingsPanel.tsx'
import '../prototype.css'
import '../live-ui.css'
import './phase2.css'

const activeCase = (): CaseAvailability => ({ caseId: 42, version: 1, state: 'active', originalStage: 'Approved', deprecatedAt: null, deprecatedBy: null, reason: null, permissions: { canDeprecate: false } })
const configuration = (): ReviewConfiguration => ({ version: 1, confirmed: false, amountBasis: null, currency: null, threshold: null, boundary: null, permissions: { canEdit: false }, updatedAt: null, updatedBy: null, auditReference: null })

/** Local, synthetic integration harness. Never sends HTTP requests or grants production permissions. */
export default function Phase2Preview() {
  const [caseValue, setCaseValue] = useState(activeCase)
  const [role, setRole] = useState('viewer')
  const [rules, setRules] = useState('pending')
  const [decision, setDecision] = useState<ReviewEvaluation['decision']>('pending_confirmation')
  const [failure, setFailure] = useState(false)
  const [revision, setRevision] = useState(0)
  const storedCase = useRef(caseValue)
  const storedSettings = useRef(configuration())
  const services = useMemo<Phase2Services>(() => ({
    getAvailability: async () => storedCase.current,
    deprecate: async (_caseId, input) => {
      if (failure) throw new Error('Simulated service failure. No confirmed result.')
      if (role !== 'executor' || !storedCase.current.permissions.canDeprecate) throw new Error('Permission denied.')
      if (input.expectedVersion !== storedCase.current.version) throw new Error('The Case changed. Reload its status.')
      storedCase.current = { ...storedCase.current, state: 'deprecated', version: storedCase.current.version + 1, deprecatedAt: new Date().toISOString(), deprecatedBy: 'Synthetic authorised operator', reason: input.reason, permissions: { canDeprecate: false } }
      return storedCase.current
    },
    getReviewConfiguration: async () => storedSettings.current,
    saveReviewConfiguration: async input => {
      if (failure) throw new Error('Simulated save failure. Reload the saved settings.')
      if (role !== 'sysadmin' || !storedSettings.current.confirmed) throw new Error('Permission denied.')
      if (input.expectedVersion !== storedSettings.current.version) throw new Error('Settings changed. Reload the saved settings.')
      storedSettings.current = { ...storedSettings.current, version: storedSettings.current.version + 1, threshold: input.threshold, updatedAt: new Date().toISOString(), updatedBy: 'Synthetic sysadmin', auditReference: `preview-audit-${storedSettings.current.version + 1}` }
      return storedSettings.current
    },
    getReviewEvaluation: async () => ({ caseId: 42, caseVersion: caseValue.version, configurationVersion: null, decision, explanation: 'Synthetic server decision for interface review.', evaluatedAmount: null, currency: null, independentReviewer: decision === 'required' }),
  }), [role, failure, decision, caseValue.version, revision])
  const reset = (nextRole = role, nextRules = rules) => {
    const next = { ...activeCase(), permissions: { canDeprecate: nextRole === 'executor' } }
    storedCase.current = next; setCaseValue(next)
    storedSettings.current = { ...configuration(), confirmed: nextRules === 'confirmed', amountBasis: nextRules === 'confirmed' ? 'Synthetic amount basis — example only' : null, currency: nextRules === 'confirmed' ? 'AUD' : null, boundary: nextRules === 'confirmed' ? 'greater_than_or_equal' : null, threshold: nextRules === 'confirmed' ? '123.45' : null, permissions: { canEdit: nextRole === 'sysadmin' } }
    setRevision(n => n + 1)
  }
  return <main className="phase2-preview">
    <header><p>EA-58 · integration preview</p><h1>Case review and retained records</h1>
      <p className="phase2-preview-notice">Local preview with fictional data. Permissions, amount basis, boundary and example amounts are test fixtures, not approved business rules. Changes stay in this page and reset on reload.</p>
    </header>
    <section className="surface phase2-panel phase2-preview-controls" aria-label="Preview scenarios">
      <label>Permission scenario<select value={role} onChange={event => { setRole(event.target.value); reset(event.target.value) }}><option value="viewer">Read only</option><option value="executor">Explicit archiving permission</option><option value="sysadmin">Explicit settings permission</option></select></label>
      <label>Rule scenario<select value={rules} onChange={event => { setRules(event.target.value); reset(role, event.target.value) }}><option value="pending">Awaiting confirmation</option><option value="confirmed">Confirmed fixture</option></select></label>
      <label>Server review decision<select value={decision} onChange={event => setDecision(event.target.value as ReviewEvaluation['decision'])}><option value="pending_confirmation">Pending confirmation</option><option value="required">Required</option><option value="not_required">Not additionally required</option></select></label>
      <label><input type="checkbox" checked={failure} onChange={event => setFailure(event.target.checked)} />Simulate save failure</label>
      <button className="button" onClick={() => reset()}>Reset preview</button>
      <button className="button" onClick={() => { const next: CaseAvailability = { ...caseValue, state: 'deprecated', version: caseValue.version + 1, deprecatedAt: '2026-10-28T00:00:00Z', deprecatedBy: 'Synthetic operator', reason: 'Duplicate source record', permissions: { canDeprecate: false } }; storedCase.current = next; setCaseValue(next) }}>Show Archived record</button>
    </section>
    <div className="phase2-preview-columns"><div>
      <CaseAvailabilityPanel key={`${role}:${revision}`} value={caseValue} services={services} onChange={setCaseValue} />
      <section className="surface phase2-panel"><h2>Case #42 · Synthetic payment review</h2><p>Original stage: Approved</p><p>Source evidence: Synthetic correspondence 42</p><h3>Update history</h3><ol><li>Created from source evidence.</li><li>Original business stage recorded as Approved.</li>{caseValue.state === 'deprecated' && <li>Marked Archived: {caseValue.reason}. Original stage and source evidence retained.</li>}</ol></section>
      <ReviewDecisionPanel value={{ caseId: 42, caseVersion: caseValue.version, configurationVersion: null, decision, explanation: 'The service supplies this decision. The browser does not evaluate the threshold.', evaluatedAmount: null, currency: null, independentReviewer: decision === 'required' }} caseId={42} caseVersion={caseValue.version} />
    </div><ReviewSettingsPanel key={`${role}:${rules}:${revision}`} services={services} /></div>
  </main>
}
