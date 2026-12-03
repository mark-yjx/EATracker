import NoteField from '../ui/NoteField.tsx'
import type { CaseRecord } from '../api/caseDetails.ts'
import type { Workflow } from './useCaseActions.ts'
import type { StageConfirmation } from './workflowDrafts.ts'
import { useEffect, useId, useRef, useState } from 'react'
import FieldLabel from '../ui/FieldLabel.tsx'

type Target = 'Approved' | 'Submitted to HR' | 'Payroll Processing'
type Method = Exclude<StageConfirmation['method'], ''>
type Field = { key: string; label: string; hint?: string; long?: boolean; error: string }
type MethodCopy = { label: string; hint?: string; fields: Field[] }

// Outcome fields keep their existing limits; nothing is truncated to fit them.
const SOURCE_MAX = 120, REFERENCE_MAX = 120, NOTE_MAX = 1000

const locator = (label: string, hint: string, error: string): Field => ({ key: 'locator', label, hint, error })
const STAGES: Record<Target, { question: string; yes: string; yesHint: string; waiting: string; how: string; save: string; saved: string; answerError: string; methodError: string; methods: Record<Method, MethodCopy> }> = {
  Approved: {
    question: 'Was this request approved?', yes: 'Yes, approval received', yesHint: 'Record the Above EA request approval received before HR submission and payment. Any later payment-difference review is recorded separately.',
    waiting: 'Not yet — still waiting', how: 'How was it approved?', save: 'Save approval', saved: 'Approval saved.',
    answerError: 'Choose whether the approval has been received.', methodError: 'Choose how it was approved.',
    methods: {
      message: { label: 'Email or message from the approver', fields: [locator('Message link or details', 'A link, or the sender, date and subject so the message can be found.', 'Add a message link or details that identify the approval.')] },
      system: { label: 'Approval recorded in a system', fields: [locator('Record number or link', 'The approval record in the system you checked.', 'Add the record number or link.'), { key: 'status', label: 'Status you saw', hint: 'For example: Approved.', error: 'Add the status you saw.' }] },
      other: { label: 'Other approval record', fields: [{ key: 'who', label: 'Who or where approved it', error: 'Say who or where approved it.' }, locator('How to find the record', 'Where someone else can find this approval.', 'Say how to find the record.')] },
    },
  },
  'Submitted to HR': {
    question: 'Has this request been submitted to HR?', yes: 'Yes, it has been submitted', yesHint: 'The request has already been sent to HR.',
    waiting: 'Not yet', how: 'How was it submitted?', save: 'Save HR submission', saved: 'HR submission saved.',
    answerError: 'Choose whether the request has been submitted to HR.', methodError: 'Choose how it was submitted.',
    methods: {
      message: { label: 'Email or message to HR', fields: [locator('Message link or details', 'A link, or the recipient, date and subject so the message can be found.', 'Add a message link or details that identify the submission.')] },
      system: { label: 'HR system or ticket', fields: [locator('Ticket or record number, or link', 'The submission in the HR system or ticket queue.', 'Add the ticket or record number, or a link.'), { key: 'status', label: 'Status you saw', hint: 'For example: Submitted.', error: 'Add the status you saw.' }] },
      other: { label: 'Other submission record', fields: [{ key: 'who', label: 'Who received it, or where', error: 'Say who received it, or where.' }, locator('How to find the record', 'Where someone else can find this submission.', 'Say how to find the record.')] },
    },
  },
  'Payroll Processing': {
    question: 'Has Payroll confirmed processing?', yes: 'Yes, confirmation received', yesHint: 'Payroll has confirmed it is processing this request. A submission receipt alone does not confirm processing.',
    waiting: 'Not yet — still waiting', how: 'How was processing confirmed?', save: 'Save processing confirmation', saved: 'Processing confirmation saved.',
    answerError: 'Choose whether Payroll has confirmed processing.', methodError: 'Choose how processing was confirmed.',
    methods: {
      message: { label: 'Email or message from Payroll', fields: [locator('Message link or details', 'A link, or the sender, date and subject so the message can be found.', 'Add a message link or details that identify the confirmation.')] },
      system: { label: 'HR or Payroll system status', fields: [locator('Record number or link', 'The record in the HR or Payroll system you checked.', 'Add the record number or link.'), { key: 'status', label: 'Processing status you saw', hint: 'A “received” or “submitted” status does not confirm processing.', error: 'Add the processing status you saw.' }] },
      other: { label: 'Other confirmation', fields: [{ key: 'who', label: 'Who or where confirmed it', error: 'Say who or where confirmed it.' }, locator('How to find the record', 'Where someone else can find this confirmation.', 'Say how to find the record.')] },
    },
  },
}
const empty: StageConfirmation = { answer: '', method: '', values: {}, context: '' }

/** The existing outcome contract: method → source, locating detail → reference, the rest → note. */
function outcome(target: Target, value: StageConfirmation) {
  const method = value.method ? STAGES[target].methods[value.method] : null
  const text = (key: string) => (value.values[`${value.method}.${key}`] ?? '').trim()
  const status = method?.fields.find(field => field.key === 'status')
  const note = [status && text('status') ? `${status.label}: ${text('status')}` : '', value.context.trim()].filter(Boolean).join('\n')
  return { source: value.method === 'other' ? text('who') : method?.label ?? '', reference: text('locator'), note }
}

export default function JourneyStageForm({ record, target, flow, locked, onFollowUp, workspaceHref }: { record: CaseRecord; target: Target; flow: Workflow; locked: boolean; onFollowUp?: () => void; workspaceHref?: string }) {
  const form = useRef<HTMLFormElement>(null)
  const id = useId()
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [attempt, setAttempt] = useState(0)
  const copy = STAGES[target]
  const { draft } = flow
  const sameDraft = draft.action === 'stage' && draft.stage === target
  const value: StageConfirmation = sameDraft && draft.confirmation ? draft.confirmation : empty
  const change = (patch: Partial<StageConfirmation>) => {
    const next = { ...value, ...patch }
    // Keep the outcome fields in step so recovery and review show what would be saved.
    const mapped = next.answer === 'yes' ? outcome(target, next) : { source: '', reference: '', note: '' }
    flow.update(sameDraft ? { confirmation: next, ...mapped } : { action: 'stage', stage: target, reason: '', confirmation: next, ...mapped })
    setErrors({})
  }
  const field = (key: string) => value.values[`${value.method}.${key}`] ?? ''
  const setField = (key: string, text: string) => change({ values: { ...value.values, [`${value.method}.${key}`]: text } })
  useEffect(() => { if (attempt) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus() }, [attempt])
  const unavailable = !record.allowed_next_stages.includes(target)
  const disabled = locked || flow.busy || flow.uncertain || flow.review || flow.stale || unavailable
  const method = value.method ? copy.methods[value.method] : null
  const mapped = outcome(target, value)
  const lengthError = (key: string) => key === 'locator' && mapped.reference.length > REFERENCE_MAX ? `Use at most ${REFERENCE_MAX} characters. For a longer link, add it under Additional context and give the sender, date and subject here.`
    : key === 'who' && mapped.source.length > SOURCE_MAX ? `Use at most ${SOURCE_MAX} characters.` : ''
  const noteTooLong = mapped.note.length > NOTE_MAX
  function validate() {
    const found: Record<string, string> = {}
    if (!value.answer) found.answer = copy.answerError
    else if (value.answer === 'yes' && !method) found.method = copy.methodError
    else if (method) for (const item of method.fields) { const issue = field(item.key).trim() ? lengthError(item.key) : item.error; if (issue) found[item.key] = issue }
    if (value.answer === 'yes' && noteTooLong) found.context = `Keep the status and additional context within ${NOTE_MAX} characters together.`
    return found
  }
  const described = (key: string) => errors[key] ? `${id}-${key}-error` : undefined
  const error = (key: string) => errors[key] ? <small className="field-error" id={`${id}-${key}-error`}>{errors[key]}</small> : null
  return <form ref={form} className="journey-stage-form" aria-label={copy.question} noValidate onSubmit={event => {
    event.preventDefault()
    if (disabled || value.answer === 'waiting') return
    const found = validate()
    setErrors(found)
    if (Object.keys(found).length) { setAttempt(n => n + 1); return }
    void flow.perform({ ...draft, action: 'stage', stage: target, ...mapped, reason: '' }, { saved: copy.saved })
  }}>
    {flow.error && <p className="case-feedback" role="alert">{flow.error}</p>}
    {flow.uncertain && <div className="case-feedback" role="alert"><p>The last save is not confirmed. Check the saved Case before trying again.</p><button type="button" className="button" disabled={flow.busy} onClick={() => void flow.readLatest()}>Check latest</button></div>}
    {(flow.review || flow.stale) && <div className="case-feedback" role="alert"><p>Your draft is kept. Saved Case: {record.stage}, version {record.version}.</p>{!unavailable ? <><button type="button" className="button" disabled={flow.busy || flow.uncertain} onClick={flow.keepDraft}>Keep my reviewed draft</button><button type="button" className="button" disabled={flow.busy || flow.uncertain} onClick={flow.reset}>Discard draft</button></> : <><p>This confirmation cannot be submitted from the saved stage. Review History if you need to check who recorded it, then continue from the saved Case.</p><button type="button" className="button" disabled={flow.busy || flow.uncertain} onClick={flow.reset}>Continue from saved Case</button></>}</div>}
    {!flow.uncertain && !flow.review && !flow.stale && unavailable && <p role="status">The Case is at {record.stage}, so this confirmation no longer applies. Reload the Case to continue from its saved stage.</p>}
    <fieldset disabled={disabled} className="journey-stage-question" aria-describedby={errors.answer ? `${id}-answer-error` : undefined}>
      <legend className="sr-only">{copy.question}</legend>
      <label className="journey-choice"><input type="radio" name={`${id}-answer`} checked={value.answer === 'yes'} aria-invalid={!!errors.answer || undefined} onChange={() => change({ answer: 'yes' })} /><span><strong>{copy.yes}</strong><small>{copy.yesHint}</small></span></label>
      <label className="journey-choice"><input type="radio" name={`${id}-answer`} checked={value.answer === 'waiting'} onChange={() => change({ answer: 'waiting' })} /><span><strong>{copy.waiting}</strong></span></label>
      {error('answer')}
    </fieldset>
    {value.answer === 'waiting' && <div className="journey-stage-waiting" role="status"><p>The Case stays at <strong>{record.stage}</strong>. Nothing is saved as a confirmation.</p><p>Record a follow-up if someone needs to chase it.</p></div>}
    {value.answer === 'yes' && <fieldset disabled={disabled} className="journey-stage-method" aria-describedby={errors.method ? `${id}-method-error` : undefined}>
      <legend>{copy.how}</legend>
      <div className="journey-method-options">{(Object.keys(copy.methods) as Method[]).map(key => <label key={key} className="journey-choice is-compact"><input type="radio" name={`${id}-method`} checked={value.method === key} aria-invalid={!!errors.method || undefined} onChange={() => change({ method: key })} /><span>{copy.methods[key].label}</span></label>)}</div>
      {error('method')}
      {method && <div className="journey-method-fields">{method.fields.map(item => <div key={item.key} className="field">
        <FieldLabel htmlFor={`${id}-${item.key}`} label={item.label} required help={item.hint} />
        <input id={`${id}-${item.key}`} aria-label={item.label} aria-required="true" aria-invalid={!!errors[item.key] || undefined} aria-describedby={described(item.key)} value={field(item.key)} onChange={event => setField(item.key, event.target.value)} />
        {error(item.key)}
      </div>)}
        <NoteField label="Additional context" caseId={record.id} value={value.context} onChange={context => change({ context })} disabled={disabled} error={errors.context} maxLength={NOTE_MAX} />
      </div>}
    </fieldset>}
    <div className="journey-submit">{value.answer === 'waiting'
      ? <>{workspaceHref && <a className="button" href={workspaceHref}>Back to workspace</a>}{onFollowUp && <button type="button" className="button primary" onClick={onFollowUp}>Record a follow-up</button>}</>
      : <><span>Case status will change to <strong>{target}</strong></span><button type="submit" className="button primary" disabled={disabled}>{flow.busy ? 'Saving…' : copy.save}</button></>}</div>
  </form>
}
