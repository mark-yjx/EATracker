import CommentEditor from '../cases/CommentEditor.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import { NoteContent } from '../ui/RichNote.tsx'
import NoteField from '../ui/NoteField.tsx'
import FieldLabel from '../ui/FieldLabel.tsx'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { hasCapability } from '../api/auth.ts'
import { ApiError } from '../api/http.ts'
import {
  createSupervisorRule,
  getCheckpointStatus,
  listRuleLifecycle,
  listSupervisorRules,
  publishSupervisorRule,
  retireSupervisorRule,
  supersedeSupervisorRule,
  validateSupervisorRule,
  type CheckpointStatus,
  type RuleDraft,
  type RuleLifecycle,
  type SupervisorRule,
} from '../api/supervisorRules.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import './ea-rules.css'

const emptyDraft = (): RuleDraft => ({
  version: '', ea_rate: '', effective_from: '', effective_to: '',
  business_validation_status: 'pending', source_reference: '', reason: '',
})

const dateText = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString('en-AU', { day: '2-digit', month: 'short', year: 'numeric' })
const timeText = (value: string) => new Date(value).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })
const stateText: Record<SupervisorRule['lifecycle_state'], string> = {
  draft: 'Draft', validated: 'Validated', publish_pending: 'Waiting for checkpoint', published: 'Published', retired: 'Retired',
}

export default function EARuleManagementPage() {
  const auth = useOptionalAuth()
  const authorised = hasCapability(auth?.identity ?? null, 'ea_rule_admin')
  const [rules, setRules] = useState<SupervisorRule[]>([])
  const [checkpoint, setCheckpoint] = useState<CheckpointStatus | null>(null)
  const [draft, setDraft] = useState<RuleDraft>(emptyDraft)
  const [superseding, setSuperseding] = useState<SupervisorRule | null>(null)
  const [history, setHistory] = useState<{ ruleId: number; entries: RuleLifecycle[] } | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busyRule, setBusyRule] = useState<number | null>(null)
  const [actionDraft, setActionDraft] = useState<{ rule: SupervisorRule; action: 'validate' | 'publish' | 'retire'; reason: string } | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = useCallback(async (signal?: AbortSignal) => {
    setError('')
    try {
      const [ruleRows, checkpointStatus] = await Promise.all([
        listSupervisorRules(signal), getCheckpointStatus(signal),
      ])
      setRules(ruleRows)
      setCheckpoint(checkpointStatus)
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      setError(cause instanceof ApiError ? cause.message : 'Could not load EA rule information.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
  }, [refresh])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSaving(true); setError(''); setNotice('')
    try {
      const result = superseding
        ? await supersedeSupervisorRule(superseding.id, { ...draft, expected_lifecycle_version: superseding.lifecycle_version })
        : await createSupervisorRule(draft)
      setNotice(superseding ? `Created ${result.version} as a new immutable revision.` : `Created ${result.version}.`)
      setDraft(emptyDraft()); setSuperseding(null)
      await refresh()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Could not save the EA rule.')
    } finally { setSaving(false) }
  }

  const act = async (rule: SupervisorRule, action: 'validate' | 'publish' | 'retire', reason: string) => {
    if (!reason.trim() || reason.length > 2000 || busyRule !== null) return
    setBusyRule(rule.id); setError(''); setNotice('')
    try {
      const body = { expected_lifecycle_version: rule.lifecycle_version, reason }
      if (action === 'validate') await validateSupervisorRule(rule.id, body)
      else if (action === 'publish') await publishSupervisorRule(rule.id, body)
      else await retireSupervisorRule(rule.id, body)
      setNotice(action === 'publish' ? 'Publication requested; the rule becomes eligible only after its checkpoint is verified.' : `${rule.version} ${action} action recorded.`)
      setActionDraft(null)
      await refresh()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : `Could not ${action} the EA rule.`)
    } finally { setBusyRule(null) }
  }

  const showHistory = async (rule: SupervisorRule) => {
    setHistory(null); setError('')
    try { setHistory({ ruleId: rule.id, entries: await listRuleLifecycle(rule.id) }) }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : 'Could not load rule history.') }
  }

  if (!authorised) return <main className="ea-page"><div className="ea-error" role="alert">You do not have permission to manage EA rules.</div></main>

  return <main className="ea-page" aria-labelledby="ea-title">
    <header className="ea-header">
      <h1 id="ea-title">EA rule management</h1>
    </header>

    {checkpoint && <section className={`ea-checkpoint ${checkpoint.status}`} aria-label="Checkpoint status">
      <div><strong>Audit checkpoint · {checkpoint.storage_mode === 'moto' ? 'Local mock' : checkpoint.storage_mode === 's3' ? 'Configured object store' : 'Not configured'}</strong>
        <p>{checkpoint.pending_count} pending · {checkpoint.anchored_count} anchored · {checkpoint.failed_count} failed</p>
      </div>
    </section>}
    {error && <div className="ea-error" role="alert">{error}</div>}
    {notice && <div className="ea-notice" role="status">{notice}</div>}

    <section className="ea-create-card" aria-labelledby="ea-create-title">
      <div className="ea-section-heading"><div><h2 id="ea-create-title">{superseding ? `Supersede ${superseding.version}` : 'Create a rule revision'}</h2></div>
        {superseding && <button className="ea-secondary" type="button" onClick={() => setSuperseding(null)}>Cancel supersede</button>}
      </div>
      <form onSubmit={submit}>
        <div className="ea-form-grid">
          <label>Version<input required maxLength={50} value={draft.version} onChange={e => setDraft({ ...draft, version: e.target.value })} /></label>
          <label>EA rate (per hour)<input required inputMode="decimal" pattern="[0-9]+(\.[0-9]{1,4})?" value={draft.ea_rate} onChange={e => setDraft({ ...draft, ea_rate: e.target.value })} placeholder="0.0000" /></label>
          <label>Effective from<input required type="date" value={draft.effective_from} onChange={e => setDraft({ ...draft, effective_from: e.target.value })} /></label>
          <label>Effective to<input required type="date" value={draft.effective_to} onChange={e => setDraft({ ...draft, effective_to: e.target.value })} /></label>
          <label>Business validation<select value={draft.business_validation_status} onChange={e => setDraft({ ...draft, business_validation_status: e.target.value as RuleDraft['business_validation_status'] })}><option value="pending">Pending</option><option value="demonstrator">Demonstrator only</option><option value="confirmed">Confirmed</option></select>{draft.business_validation_status !== 'confirmed' && <small role="note">Cannot be published or changed later; a Confirmed version must supersede it.</small>}</label>
          <div className="field ea-wide"><FieldLabel htmlFor="ea-rule-source-reference" label="Source reference" help="Do not enter customer data in the source reference." /><input id="ea-rule-source-reference" required maxLength={500} value={draft.source_reference} onChange={e => setDraft({ ...draft, source_reference: e.target.value })} placeholder="Authoritative source or synthetic demo reference" /></div>
          <NoteField className="ea-wide" label="Reason for change" value={draft.reason} onChange={value => setDraft({ ...draft, reason: value })} required maxLength={2000} disabled={saving} />
        </div>
        <button className="ea-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : superseding ? 'Create superseding revision' : 'Create draft revision'}</button>
      </form>
    </section>

    <section className="ea-rules-section" aria-labelledby="ea-rules-title">
      <div className="ea-section-heading"><h2 id="ea-rules-title">Rule revisions</h2><button className="ea-secondary" type="button" onClick={() => void refresh()} disabled={loading}>Refresh</button></div>
      {loading ? <p role="status">Loading rules…</p> : rules.length === 0 ? <p className="ea-empty">No rule revisions are recorded yet.</p> : <div className="ea-table-wrap"><table className="ea-table"><thead><tr><th>Version</th><th>Rate</th><th>Effective period</th><th>Validation</th><th>Lifecycle</th><th>Actions</th></tr></thead>
        <tbody>{rules.map(rule => <tr key={rule.id}>
          <td data-label="Version"><strong>{rule.version}</strong><small>{rule.source_reference || 'Legacy provisioned rule'}{rule.supersedes_rule_id ? ` · supersedes #${rule.supersedes_rule_id}` : ''}</small></td>
          <td data-label="Rate">${rule.ea_rate}/hr</td><td data-label="Effective period">{dateText(rule.effective_from)} – {dateText(rule.effective_to)}</td>
          <td data-label="Validation">{rule.business_validation_status}</td><td data-label="Lifecycle"><span className={`ea-state ${rule.lifecycle_state}`}>{stateText[rule.lifecycle_state]}</span></td>
          <td className="ea-actions" data-label="Actions">
            {(rule.lifecycle_state === 'draft' || rule.lifecycle_state === 'validated') && <button type="button" onClick={() => { setError(''); setActionDraft({ rule, action: 'validate', reason: '' }) }} disabled={busyRule === rule.id}>Validate</button>}
            {rule.lifecycle_state === 'validated' && <button type="button" onClick={() => { setError(''); setActionDraft({ rule, action: 'publish', reason: '' }) }} disabled={busyRule === rule.id || rule.business_validation_status !== 'confirmed'} title={rule.business_validation_status !== 'confirmed' ? 'Only a Confirmed rule can be published. Supersede this rule with a Confirmed version.' : undefined}>Publish</button>}
            {rule.lifecycle_state !== 'retired' && <button type="button" onClick={() => { setError(''); setActionDraft({ rule, action: 'retire', reason: '' }) }} disabled={busyRule === rule.id}>Retire</button>}
            {rule.lifecycle_state !== 'retired' && <button type="button" onClick={() => { setSuperseding(rule); setDraft({ ...emptyDraft(), effective_from: rule.effective_from, effective_to: rule.effective_to, business_validation_status: rule.business_validation_status }) }}>Supersede</button>}
            <button type="button" onClick={() => void showHistory(rule)}>History</button>
          </td>
        </tr>)}</tbody></table></div>}
    </section>

    {history && <section className="ea-history" aria-live="polite"><div className="ea-section-heading"><h2>History · {rules.find(rule => rule.id === history.ruleId)?.version}</h2><button className="ea-secondary" onClick={() => setHistory(null)}>Close</button></div>
      <ol>{history.entries.map(entry => <li key={entry.lifecycle_version}><strong>{stateText[entry.action === 'created' ? 'draft' : entry.action === 'validated' ? 'validated' : entry.action === 'published' ? 'published' : 'retired']}</strong><time>{timeText(entry.occurred_at)}</time><NoteContent value={entry.reason} format="markdown" />{entry.validation_evidence && <small>Server validation: {JSON.stringify(entry.validation_evidence)}</small>}</li>)}</ol>
    </section>}
    <ResponsiveDialog open={actionDraft !== null} title={actionDraft ? `${actionDraft.action[0].toUpperCase()}${actionDraft.action.slice(1)} ${actionDraft.rule.version}` : 'Rule decision'} onClose={() => { if (busyRule === null) setActionDraft(null) }} wide footer={<><button type="button" className="button" disabled={busyRule !== null} onClick={() => setActionDraft(null)}>Cancel</button><button type="button" className="button primary" disabled={busyRule !== null || !actionDraft?.reason.trim() || actionDraft.reason.length > 2000} onClick={() => { if (actionDraft) void act(actionDraft.rule, actionDraft.action, actionDraft.reason.trim()) }}>{busyRule !== null ? 'Saving…' : 'Confirm decision'}</button></>}>
      {actionDraft && <><CommentEditor label="Rule decision reason" value={actionDraft.reason} onChange={reason => setActionDraft({ ...actionDraft, reason })} required disabled={busyRule !== null} maxLength={2000} onError={setError} rows={6} /><div className="note-dialog-count"><span>Reason required</span><span>{actionDraft.reason.length.toLocaleString()} / 2,000</span></div>{error && <p role="alert">{error}</p>}</>}
    </ResponsiveDialog>
  </main>
}
