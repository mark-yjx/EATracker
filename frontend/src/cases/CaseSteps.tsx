import NoteField from '../ui/NoteField.tsx'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import type { CaseRecord } from '../api/caseDetails.ts'
import Icon from '../ui/Icon.tsx'
import { MOVE_COPY, type Checklist, type SectionKey } from './checklist.ts'
import type { Workflow } from './useCaseActions.ts'
import { blankWorkflow } from './workflowDrafts.ts'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import { LockNote } from './WorkflowPanel.tsx'

type StepsProps = {
  list: Checklist; record: CaseRecord; flow: Workflow; locked: boolean; onUnlock: () => void
  /** The part of the page where a step's work happens, shown inside the current step. */
  section: (key: SectionKey) => ReactNode
  onOpenSection?: (key: SectionKey) => void
  skipping: boolean; onSkip: (skipping: boolean) => void
}

/** The steps that move this Case to its next stage, in order, with the current one open. */
export default function CaseSteps({ list, record, flow, locked, onUnlock, section, onOpenSection, skipping, onSkip }: StepsProps) {
  if (list.kind !== 'steps') {
    const [title, detail] = list.kind === 'waiting' ? [list.title, list.detail]
      : list.kind === 'complete' ? ['Case complete', 'Reconciled. Nothing else to do.']
      : ['Check this case', `The stage “${list.stage}” is not recognised. Review the history before changing anything.`]
    return <section id="case-steps" className="case-steps surface is-quiet" aria-label="Next steps" tabIndex={-1}>
      <div className="steps-head"><h2>{title}</h2></div>{detail && <p className="steps-detail">{detail}</p>}
    </section>
  }
  const { steps, target } = list
  const move = steps.length - 1
  const active = skipping ? move : list.current
  const done = steps.filter(step => step.done).length
  const currentTitle = steps[list.current]?.title ?? ''
  const canSkip = !['Paid', 'Reconciled'].includes(target) && !list.ready && steps[list.current]?.id !== 'blocker'
  return <section id="case-steps" className="case-steps surface" aria-labelledby="case-steps-title" tabIndex={-1}>
    <div className="steps-head"><h2 id="case-steps-title">To move to {target}</h2></div>
    <ol className="steps">{steps.map((step, index) => {
      if (step.done) return null
      const state = index === active ? 'current' : skipping && index < move ? 'skipped' : 'upcoming'
      // Comparison loading can advance to settling a difference while the same
      // payment form is being edited. Preserve that form as the current step moves.
      const key = state === 'current' && step.id !== 'move' ? `work-${step.section}` : step.id
      return <li key={key} className={`step is-${state}`} aria-current={state === 'current' ? 'step' : undefined}>
        <span className="step-marker" aria-hidden="true">{index + 1}</span>
        <div className="step-body">
          <h3 className="step-title">{step.title}<span className="sr-only"> ({state === 'current' ? 'current step' : state === 'skipped' ? 'skipped' : 'not started'})</span></h3>
          {state !== 'current' && <p className="step-summary">{state === 'skipped' ? `Skipped · ${step.summary}` : step.summary}</p>}
          {state === 'current' && step.id !== 'move' && <>
            <p className="step-summary">{step.summary}</p>
            {step.section && <div className="step-work">{onOpenSection ? <button className="button" onClick={() => onOpenSection(step.section!)}>Open {step.section === 'payment' ? 'payment & evidence' : step.section}</button> : section(step.section)}</div>}
            {canSkip && <button type="button" className="link step-skip" onClick={() => onSkip(true)}>Skip to “{MOVE_COPY[target as keyof typeof MOVE_COPY].title}” and record a reason</button>}
          </>}
          {state === 'current' && step.id === 'move' && (locked ? <LockNote onUnlock={onUnlock} />
            : ['Paid', 'Reconciled'].includes(target) ? <div aria-label="Evidenced completion required"><p>Use the server-authorised evidenced final-payment or explicit reconciliation-completion action in Payment &amp; evidence. A green comparison or correction approval does not complete payment. Partial instalments remain in Payroll Processing.</p>{onOpenSection && <button className="button" onClick={() => onOpenSection('payment')}>Open payment &amp; evidence</button>}</div> : <MoveForm key={`${record.stage}:${skipping}`} record={record} target={target} flow={flow} skipping={skipping && !list.ready} onCancelSkip={() => onSkip(false)} />)}
          {state === 'upcoming' && step.id === 'move' && <div className="step-locked">
            <button type="button" className="button primary" disabled>Move to {target}</button>
            <span>Finish “{currentTitle}” first.</span>
          </div>}
        </div>
      </li>
    })}</ol>
    {done > 0 && <details className="steps-done"><summary><span className="steps-done-mark" aria-hidden="true"><Icon name="check" size={16} /></span><strong>{done} {done === 1 ? 'step' : 'steps'} done</strong><span className="steps-done-list"> · {steps.filter(step => step.done).map(step => step.title).join(', ')}</span><Icon name="chevron" size={16} /></summary>
      <ol className="steps">{steps.map((step, index) => step.done && <li key={step.id} className="step is-done"><span className="step-marker" aria-hidden="true"><Icon name="check" size={14} /></span><div className="step-body"><h3 className="step-title">{step.title}<span className="sr-only"> (done)</span></h3><p className="step-summary">{step.summary}</p></div></li>)}</ol>
    </details>}
  </section>
}

/** Records the evidence for the move and moves the Case in one save. */
function MoveForm({ record, target, flow, skipping, onCancelSkip }: {
  record: CaseRecord; target: string; flow: Workflow; skipping: boolean; onCancelSkip: () => void
}) {
  const copy = MOVE_COPY[target as keyof typeof MOVE_COPY]
  const [values, setValues] = useState({ source: '', reference: '', note: '', reason: '' })
  useUnsavedChanges(Object.values(values).some(value => value.trim().length > 0))
  const [errors, setErrors] = useState<Record<string, string>>({})
  // After a failed submit, focus the first field to fix, in the same render pass (not a later frame).
  const [attempt, setAttempt] = useState(0)
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => { if (attempt) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus() }, [attempt])
  const set = (key: keyof typeof values) => (value: string) => { setValues(previous => ({ ...previous, [key]: value })); setErrors(previous => ({ ...previous, [key]: '' })) }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const invalid: Record<string, string> = {}
    if (!values.source.trim()) invalid.source = 'Say where this evidence comes from.'
    if (skipping && !values.reason.trim()) invalid.reason = 'Say why the earlier steps are skipped.'
    setErrors(invalid)
    if (Object.keys(invalid).length) { setAttempt(n => n + 1); return }
    void flow.perform({
      ...blankWorkflow(record.version), action: 'stage', stage: target,
      source: values.source, reference: values.reference, note: values.note,
      reason: skipping ? `Skipped checklist steps: ${values.reason.trim()}` : '',
    })
  }
  const field = (key: 'source' | 'reference' | 'note' | 'reason', label: string, placeholder = '', multiline = false, required = false) =>
    multiline ? <NoteField label={label} caseId={record.id} className={`field-${key}`} value={values[key]} onChange={value => set(key)(value)} error={errors[key]} required={required} disabled={flow.busy || flow.uncertain} maxLength={1000} placeholder={placeholder} />
      : <label className={`field field-${key}`}><span>{label}{required && <b className="required"> *</b>}</span>
        <input aria-label={label} aria-invalid={!!errors[key]} maxLength={120} placeholder={placeholder} value={values[key]} onChange={event => set(key)(event.target.value)} />
        {errors[key] && <small className="field-error">{errors[key]}</small>}
      </label>
  return <form ref={form} id="advance-form" className="move-form" onSubmit={submit} noValidate aria-label={copy.title}>
    {skipping && <p className="skip-note"><Icon name="info" size={15} />Earlier steps are not finished. Your reason is saved in the history.</p>}
    {flow.error && <p className="case-feedback" role="alert">{flow.error}</p>}
    <div className="move-grid">{field('source', 'Evidence source', copy.source, false, true)}{field('reference', 'Reference', copy.reference)}</div>
    {field('note', 'Note', 'Anything a colleague should know', true)}
    {skipping && field('reason', 'Reason for skipping', 'Why the case can move on now', true, true)}
    <div className="inline-actions">
      <button className="button primary" type="submit" disabled={flow.busy || flow.uncertain}>{flow.busy ? 'Saving…' : `Move to ${target}`}</button>
      {skipping && <button className="button subtle" type="button" onClick={onCancelSkip}>Back to the steps</button>}
    </div>
  </form>
}
