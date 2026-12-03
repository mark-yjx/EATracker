import NoteField from '../ui/NoteField.tsx'
import { useEffect, useRef, useState } from 'react'
import type { Phase2Services, ReviewConfiguration, PolicyConfirmationInput } from './contracts.ts'
import { formatTimestamp as formatDateTimeSeconds } from '../dateTime.ts'
import LatePaymentSettings from './LatePaymentSettings.tsx'
import PolicyDashboard from '../policies/PolicyDashboard.tsx'
import './phase2.css'

/** The server owns amount basis, boundary, permissions and threshold evaluation. */
export default function ReviewSettingsPanel({ services }: { services: Phase2Services }) {
  return services.policySettings ? <PolicyDashboard services={services.policySettings} /> : <LegacyReviewSettingsPanel services={services} />
}

// Synthetic Phase 2 preview adapters retain their original demonstration form.
// Live adapters always supply policySettings and use frozen preview/publication.
function LegacyReviewSettingsPanel({ services }: { services: Phase2Services }) {
  const [value, setValue] = useState<ReviewConfiguration | null>(null)
  const [amount, setAmount] = useState('')
  const [basis, setBasis] = useState<PolicyConfirmationInput['amountBasis'] | ''>('')
  const [boundary, setBoundary] = useState<PolicyConfirmationInput['boundary'] | ''>('')
  const [currency, setCurrency] = useState('')
  const [reference, setReference] = useState('')
  const [approved, setApproved] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [mustReload, setMustReload] = useState(false)
  const inFlight = useRef(false)
  const generation = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    const token = ++generation.current
    setValue(null); setError(''); setNotice('')
    services.getReviewConfiguration(controller.signal).then(saved => {
      if (controller.signal.aborted || token !== generation.current) return
      setValue(saved); setAmount(saved.threshold ?? ''); setMustReload(false)
    }).catch(cause => { if (!controller.signal.aborted && token === generation.current) setError(cause instanceof Error ? cause.message : 'Review settings are unavailable.') })
    return () => { controller.abort(); generation.current++ }
  }, [services, attempt])
  const editable = !!value?.permissions.canEdit && value.confirmed && !!value.amountBasis && !!value.currency && !!value.boundary
  const setup = !!value && !value.confirmed && !!value.permissions.canConfirm && !!services.confirmReviewConfiguration
  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!value || (!editable && !setup) || inFlight.current || mustReload) return
    // Decimal text only: do not round or convert payroll values through a JS Number.
    if (!/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(amount) || !/[1-9]/.test(amount)) { setError('Enter a positive amount with up to two decimal places (maximum 12 whole digits).'); return }
    if (!reason.trim() || reason.trim().length > 1000) { setError('Provide a reason within 1,000 characters.'); return }
    if (setup && (!approved || !reference.trim() || !/^[A-Z]{3}$/.test(currency) || !basis || !boundary)) { setError('Confirm the authorised amount basis, boundary, decision reference and three-letter currency.'); return }
    inFlight.current = true; setBusy(true); setError(''); setNotice('')
    const token = generation.current
    try {
      const input = { expectedVersion: value.version, submissionId: crypto.randomUUID(), threshold: amount, reason: reason.trim() }
      const saved = setup && services.confirmReviewConfiguration
        ? await services.confirmReviewConfiguration({ ...input, amountBasis: basis as PolicyConfirmationInput['amountBasis'], boundary: boundary as PolicyConfirmationInput['boundary'], currency, confirmationReference: reference.trim() })
        : await services.saveReviewConfiguration(input)
      if (token !== generation.current) return
      if (saved.version <= value.version || !saved.auditReference) throw new Error('The persisted, audited configuration could not be confirmed.')
      setValue(saved); setAmount(saved.threshold ?? ''); setReason(''); setNotice('Review settings saved. The audited values shown here were returned by the service.')
    } catch (cause) {
      if (token !== generation.current) return
      setError(cause instanceof Error ? cause.message : 'The save could not be confirmed.'); setMustReload(true)
    } finally { inFlight.current = false; if (token === generation.current) setBusy(false) }
  }
  return <><section className="surface phase2-panel" aria-label="Review threshold settings">
    <h2>Review threshold settings</h2>
    {!value && !error && <p role="status">Loading review settings…</p>}
    {error && <p role="alert">{error}</p>}
    {(!value || mustReload) && error && <button className="button" disabled={busy} onClick={() => setAttempt(n => n + 1)}>Reload saved settings</button>}
    {value && <>
      {!value.confirmed && <p>Threshold rules are awaiting confirmation. Existing review requirements remain in effect.</p>}
      <dl className="phase2-facts"><div><dt>Amount basis</dt><dd>{value.amountBasis === 'actual_payment_amount' ? 'Actual Above EA payment amount' : value.amountBasis === 'absolute_variance' ? 'Absolute payment difference' : value.amountBasis ?? 'Not confirmed'}</dd></div><div><dt>Saved threshold</dt><dd>{value.threshold === null ? 'Not configured' : `${value.currency ?? ''} ${value.threshold}`}</dd></div><div><dt>Boundary</dt><dd>{value.boundary === 'greater_than' ? 'Above threshold' : value.boundary === 'greater_than_or_equal' ? 'At or above threshold' : 'Not confirmed'}</dd></div><div><dt>Last updated</dt><dd>{value.updatedAt ? formatDateTimeSeconds(value.updatedAt) : 'Not supplied'}{value.updatedBy && ` · ${value.updatedBy}`}</dd></div><div><dt>Audit reference</dt><dd>{value.auditReference ?? 'Not supplied'}</dd></div></dl>
      {!value.permissions.canEdit && !setup && <p>Your current permissions allow viewing these settings only.</p>}
      {(editable || setup) && <form aria-label={setup ? "Confirm review policy" : "Edit review threshold"} onSubmit={save} noValidate>
        <fieldset disabled={busy || mustReload}><legend>{setup ? 'Configure the approved policy' : 'Update threshold'}</legend>
          {setup && <>
            <p>No example threshold is an approved policy. Record only the authorised basis, amount and strict/inclusive boundary. Protected corrections always require independent review, regardless of amount.</p>
            <label className="field">Amount basis<select value={basis} onChange={event => setBasis(event.target.value as PolicyConfirmationInput['amountBasis'])}><option value="">Select the authorised amount basis</option><option value="actual_payment_amount">Actual Above EA payment amount</option><option value="absolute_variance">Absolute payment difference</option></select></label>
            <label className="field">Currency<input value={currency} maxLength={3} onChange={event => setCurrency(event.target.value.toUpperCase())} /></label>
            <label className="field">Threshold boundary<select value={boundary} onChange={event => setBoundary(event.target.value as PolicyConfirmationInput['boundary'])}><option value="">Select the authorised boundary</option><option value="greater_than_or_equal">At or above threshold</option><option value="greater_than">Above threshold</option></select></label>
            <label className="field">Approved decision reference<input value={reference} maxLength={500} onChange={event => setReference(event.target.value)} /></label>
            <label><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} />I am recording an authorised policy decision.</label>
          </>}
          <label className="field">Threshold amount ({setup ? currency : value.currency})<input inputMode="decimal" value={amount} maxLength={15} onChange={event => setAmount(event.target.value)} /></label>
          <NoteField label="Reason for threshold change" value={reason} onChange={setReason} required disabled={busy || mustReload} />
          <button className="button primary" disabled={amount === value.threshold}>{busy ? 'Saving…' : setup ? 'Confirm review policy' : 'Save review settings'}</button>
        </fieldset>
      </form>}
    </>}
    {notice && <p role="status">{notice}</p>}
  </section>{services.latePaymentPolicy && <LatePaymentSettings services={services.latePaymentPolicy} />}</>
}
