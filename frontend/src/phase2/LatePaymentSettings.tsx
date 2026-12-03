import NoteField from '../ui/NoteField.tsx'
import { useEffect, useRef, useState } from 'react'
import type { LatePaymentPolicy, Phase2Services } from './contracts.ts'
import { formatTimestamp } from '../dateTime.ts'
import PolicyDashboard from '../policies/PolicyDashboard.tsx'

export default function LatePaymentSettings({ services }: { services: NonNullable<Phase2Services['latePaymentPolicy']> }) {
  return services.policySettings ? <PolicyDashboard services={services.policySettings} /> : <LegacyLatePaymentSettings services={services} />
}

function LegacyLatePaymentSettings({ services }: { services: NonNullable<Phase2Services['latePaymentPolicy']> }) {
  const [policy, setPolicy] = useState<LatePaymentPolicy | null>(null)
  const [days, setDays] = useState('')
  const [reason, setReason] = useState('')
  const [reference, setReference] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [uncertain, setUncertain] = useState(false)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const flight = useRef(false)
  const epoch = useRef(0)
  useEffect(() => {
    const controller = new AbortController(); const generation = ++epoch.current
    setError(''); setPolicy(null)
    services.read(controller.signal).then(value => { if (!controller.signal.aborted && generation === epoch.current) { setPolicy(value); setDays(value.follow_up_after_days === null ? '' : String(value.follow_up_after_days)); setUncertain(false) } }).catch(cause => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Policy unavailable.') })
    return () => { controller.abort(); epoch.current++ }
  }, [services, attempt])
  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (flight.current || !policy || !services.canEdit || uncertain) return
    if (!/^\d{1,3}$/.test(days) || Number(days) > 365 || !reason.trim() || !reference.trim()) { setError('Enter 0–365 Sydney calendar days, a reason and a decision reference.'); return }
    flight.current = true; setBusy(true); setError(''); const generation = epoch.current
    try {
      const value = await services.save({ expected_version: policy.version, follow_up_after_days: Number(days), reason: reason.trim(), decision_reference: reference.trim() })
      if (generation !== epoch.current) return
      if (value.version <= policy.version || !value.configured) throw new Error('The new policy version could not be confirmed.')
      setPolicy(value); setNotice('Saved delayed-payment policy. Historical evidence is retained.'); setReason(''); setReference('')
    } catch (cause) { if (generation === epoch.current) { setError(cause instanceof Error ? cause.message : 'Save outcome unknown.'); setUncertain(true) } }
    finally { flight.current = false; if (generation === epoch.current) setBusy(false) }
  }
  return <section className="surface phase2-panel" aria-label="Delayed-payment policy"><h2>Delayed-payment follow-up policy</h2><p>Elapsed Sydney calendar days from an evidenced expected payment date; independent of payroll submission cutoff risk. No default threshold is assumed.</p>
    {!policy && !error && <p role="status">Loading delayed-payment policy…</p>}
    {policy && <><p>{policy.configured ? `Saved threshold: ${policy.follow_up_after_days} Sydney calendar days` : 'Policy not configured'}</p><p>Version {policy.version} · {policy.updated_at ? formatTimestamp(policy.updated_at) : 'No saved decision'} · {policy.decision_reference ?? 'No decision reference'}</p>
      {services.canEdit && <form aria-label="Edit delayed-payment policy" onSubmit={save}><fieldset disabled={busy || uncertain}><label className="field">Follow-up after days<input inputMode="numeric" value={days} onChange={event => setDays(event.target.value)} /></label><NoteField label="Delay policy reason" value={reason} onChange={setReason} required disabled={busy || uncertain} /><label className="field">Delay policy decision reference<input value={reference} maxLength={300} onChange={event => setReference(event.target.value)} /></label><button className="button primary">Save delayed-payment policy</button></fieldset></form>}
    </>}{notice && <p role="status">{notice}</p>}{error && <p role="alert">{error}</p>}{(uncertain || !policy && !!error) && <button className="button" disabled={busy} onClick={() => setAttempt(n => n + 1)}>Reload saved delayed-payment policy</button>}
  </section>
}
