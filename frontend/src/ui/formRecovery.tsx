import { ApiError, formFieldErrors } from '../api/http.ts'

export type WriteFailure = 'rejected' | 'conflict' | 'authorization' | 'uncertain'
export function writeFailure(cause: unknown): WriteFailure {
  if (!(cause instanceof ApiError)) return 'uncertain'
  if (cause.status === 401 || cause.status === 403) return 'authorization'
  if ([404, 409, 412].includes(cause.status) || Object.keys(cause.fields).some(key => key.endsWith('expected_version') || key.endsWith('expected_case_version'))) return 'conflict'
  // These responses reject the request. A timeout or an unknown server response does not.
  if ([400, 413, 415, 422, 429].includes(cause.status)) return 'rejected'
  return 'uncertain'
}
export function responseFields(cause: unknown): Record<string, string> {
  return cause instanceof ApiError ? formFieldErrors(cause) : {}
}
export function fieldErrorProps(prefix: string, name: string, errors: Record<string, string>, hint?: string) {
  return {
    'aria-invalid': errors[name] ? true as const : undefined,
    'aria-describedby': [hint, errors[name] ? `${prefix}-${name}-error` : ''].filter(Boolean).join(' ') || undefined,
  }
}
export function FieldError({ prefix, name, errors }: { prefix: string; name: string; errors: Record<string, string> }) {
  return errors[name] ? <span id={`${prefix}-${name}-error`} className="form-field-error">{errors[name]}</span> : null
}
export function valuesMatch(saved: Record<string, unknown>, draft: Record<string, unknown>): boolean {
  return Object.entries(draft).every(([key, value]) => {
    const actual = saved[key]
    if (['cutoff', 'special_deadline', 'deadline'].includes(key) && value && actual) return Date.parse(String(value)) === Date.parse(String(actual))
    return (actual ?? null) === (value ?? null)
  })
}
export type ReviewRow = { label: string; saved: string; draft: string }
export function DraftReview({ rows, matched, canResume, onResume, onClose, busy, historyCount }: { rows: ReviewRow[]; matched: boolean; canResume: boolean; onResume: () => void; onClose: () => void; busy: boolean; historyCount: number }) {
  return <section className="form-state-review" aria-label="Review saved state and draft">
    <h3>Saved state and your draft</h3>
    <p>{matched ? 'This change is already reflected in the saved state or history. No repeat submission is needed.' : 'Your draft has been kept. Review the latest saved values before continuing.'}</p>
    <div className="form-review-scroll"><table><thead><tr><th>Field</th><th>Saved now</th><th>Your draft</th></tr></thead><tbody>{rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.saved || '—'}</td><td>{row.draft || '—'}</td></tr>)}</tbody></table></div>
    <p className="field-help">Latest state and {historyCount} history {historyCount === 1 ? 'entry' : 'entries'} loaded. Continuing only unlocks the draft; it does not submit it.</p>
    <div className="coordination-buttons"><button type="button" className="button" disabled={busy} onClick={onClose}>{matched ? 'Close reviewed change' : 'Discard this draft'}</button>{!matched && canResume && <button type="button" className="button primary" disabled={busy} onClick={onResume}>Keep draft and continue editing</button>}</div>
    {!matched && !canResume && <p className="field-help">This operation is no longer available. Your draft remains visible for review.</p>}
  </section>
}
