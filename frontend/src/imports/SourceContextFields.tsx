import AustralianDateInput from '../ui/AustralianDateInput.tsx'
import { useId } from 'react'
import FieldLabel from '../ui/FieldLabel.tsx'
import type { AmountBasis, Coverage, SourceContext } from '../api/paymentIntake.ts'

export type ContextDraft = { source_name: string; source_context: string; source_kind: SourceContext['source_kind']; amount_basis: AmountBasis; coverage_status: Coverage; currency: string; period_start: string; period_end: string; cutoff_at: string }
export const emptyContext: ContextDraft = { source_name: '', source_context: '', source_kind: 'supplied', amount_basis: 'unknown', coverage_status: 'unknown', currency: '', period_start: '', period_end: '', cutoff_at: '' }

const BASES: [AmountBasis, string][] = [['above_ea_supplement', 'Above EA supplement'], ['total_pay', 'Total pay'], ['base_ea', 'Base EA'], ['unknown', 'Not stated']]
const COVERAGE: [Coverage, string][] = [['complete', 'Complete for the period'], ['partial', 'Partial'], ['unknown', 'Not stated']]

/** Default source names remain editable; stable source/context values identify repeat deliveries. */
export function contextProblem(draft: ContextDraft): string | null {
  if (!draft.source_name.trim() || !draft.source_context.trim()) return 'Enter a source name and describe the ledger or export it came from.'
  if (draft.cutoff_at && !Number.isFinite(new Date(draft.cutoff_at).getTime())) return 'Enter a valid coverage cutoff date and time.'
  if ([draft.period_start, draft.period_end].some(value => value && !/^\d{4}-\d{2}-\d{2}$/.test(value))) return 'Enter period dates as DD/MM/YYYY.'
  if (draft.period_start && draft.period_end && draft.period_start > draft.period_end) return 'Period end must be on or after period start.'
  if (draft.coverage_status === 'complete' && (!draft.period_start || !draft.period_end || !draft.cutoff_at)) return 'Complete coverage requires a period start, period end and coverage cutoff.'
  return null
}

export const toSourceContext = (draft: ContextDraft): SourceContext => ({
  ...draft, source_name: draft.source_name.trim(), source_context: draft.source_context.trim(), currency: draft.currency.trim() || null,
  period_start: draft.period_start || null, period_end: draft.period_end || null, cutoff_at: draft.cutoff_at ? new Date(draft.cutoff_at).toISOString() : null,
})

export default function SourceContextFields({ draft, onChange, fields }: { draft: ContextDraft; onChange: (draft: ContextDraft) => void; fields?: (keyof ContextDraft)[] }) {
  const id = useId()
  const show = (field: keyof ContextDraft) => !fields || fields.includes(field)
  return <>
    {show('source_name') && <div className="field"><FieldLabel htmlFor={`${id}-source-name`} label="Source name" help="Use the same source name and ledger context for later deliveries from this source." /><input id={`${id}-source-name`} value={draft.source_name} maxLength={120} onChange={event => onChange({ ...draft, source_name: event.target.value })} /></div>}
    {show('source_context') && <label className="field">Source context (ledger or export)<input value={draft.source_context} maxLength={300} onChange={event => onChange({ ...draft, source_context: event.target.value })} /></label>}
    {show('source_kind') && <label className="field">Source kind<select value={draft.source_kind} onChange={event => onChange({ ...draft, source_kind: event.target.value as SourceContext['source_kind'] })}><option value="supplied">Supplied</option><option value="synthetic">Synthetic sample</option></select></label>}
    {show('amount_basis') && <label className="field">Amount basis<select value={draft.amount_basis} onChange={event => onChange({ ...draft, amount_basis: event.target.value as AmountBasis })}>{BASES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
    {show('coverage_status') && <label className="field">Coverage<select value={draft.coverage_status} onChange={event => onChange({ ...draft, coverage_status: event.target.value as Coverage })}>{COVERAGE.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>}
    {show('currency') && <label className="field">Currency (optional)<input value={draft.currency} maxLength={3} onChange={event => onChange({ ...draft, currency: event.target.value })} /></label>}
    {show('period_start') && <label className="field">Period start (DD/MM/YYYY)<AustralianDateInput value={draft.period_start} onChange={value => onChange({ ...draft, period_start: value })} /></label>}
    {show('period_end') && <label className="field">Period end (DD/MM/YYYY)<AustralianDateInput value={draft.period_end} onChange={value => onChange({ ...draft, period_end: value })} /></label>}
    {show('cutoff_at') && <div className="field"><FieldLabel htmlFor={`${id}-cutoff`} label="Coverage cutoff (your timezone)" help={`The cutoff is the last time covered by this delivery, entered in ${Intl.DateTimeFormat().resolvedOptions().timeZone}. Complete coverage requires both period dates and this cutoff.`} /><input id={`${id}-cutoff`} type="datetime-local" value={draft.cutoff_at} onChange={event => onChange({ ...draft, cutoff_at: event.target.value })} /></div>}
  </>
}
