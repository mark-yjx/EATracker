import NoteField from './ui/NoteField.tsx'
import { FormEvent, Fragment, MouseEvent as ReactMouseEvent, ReactNode, cloneElement, isValidElement, useEffect, useId, useRef, useState } from 'react'
import Accounts from './accounts/AccountsPage.tsx'
import { hasCapability } from './api/auth.ts'
import { accountAccess, canOpenArea, capabilityKey, requestedArea, isLiveArea, areaHref, type LiveArea } from './auth/access.ts'
import AccessDenied from './auth/AccessDenied.tsx'
import { loadDemoLogins, type DemoLogin } from './auth/demoLogin.ts'
import { createCase, newSubmissionId, ownerLabel } from './api/cases.ts'
import { ApiError, NetworkError, formFieldErrors } from './api/http.ts'
import { type SignInFailure, useAuth, useMe, useOptionalAuth } from './auth/AuthContext.tsx'
import { clearDraft, hasContent, loadDraft, saveDraft } from './drafts.ts'
import { loadResume, saveResume } from './resume.ts'
import { type CaseFormValues, LIMITS, emptyCaseForm, hasErrors, validateCaseForm, OPTIONAL_FIELDS, hasOptionalContent } from './validation.ts'
import { navigateToCase } from './cases/routes.ts'
import ImportsPage from './imports/ImportsPage.tsx'
import BatchReconciliation from './reconciliation/BatchReconciliation.tsx'
import PolicyDashboard from './policies/PolicyDashboard.tsx'

import WorkspacePage from './cases/WorkspacePage.tsx'
import PayrollPage from './cases/PayrollPage.tsx'
import InsightsPage from './cases/InsightsPage.tsx'
import EARuleManagementPage from './supervisor/EARuleManagementPage.tsx'
import TimeZoneNotice from './ui/TimeZoneNotice.tsx'
import ResponsiveDialog from './ui/ResponsiveDialog.tsx'
import Icon, { type IconName } from './ui/Icon.tsx'
import FieldLabel from './ui/FieldLabel.tsx'
import { useDialogFocus } from './ui/useDialogFocus.ts'
import { currentImportTask, importTaskNames } from './imports/ImportSourcesNav.tsx'
import { usePageTitle } from './pageTitle.ts'
import './prototype.css'
import './live-ui.css'
import './shell.css'

// Design-review scaffolding (Storyboard, review bar, prototype controls) is for demonstrations only.
// The signed-in staff UI hides it unless the build sets VITE_DESIGN_REVIEW=1, which also skips sign-in.
const DESIGN_REVIEW = import.meta.env.VITE_DESIGN_REVIEW === '1'
const CLIENT_DEMO = import.meta.env.VITE_CLIENT_DEMO === '1'
/** The only place the demo explains its data. Records and panels carry no demo labels. */
const DEMO_DATA_NOTICE = 'Demo: all data is fictional. Nothing is paid, approved or sent. Please don’t enter real payroll details.'

type Page = LiveArea
  | 'Reconciliation'
  | 'Rules'
  | 'Operations metrics'
  | 'Help'
  | 'Management summary'
type CaseTab = 'Overview' | 'Calculation' | 'Documents' | 'History' | 'Comments'
type WorkspaceState = 'ready' | 'loading' | 'error'
type DocumentState = 'suggestions' | 'failure' | 'unavailable'
type ManagementState = 'ready' | 'empty' | 'failure' | 'denied'
type SessionState = 'login' | 'failed' | 'expired' | 'inactive'
type NewCaseState = 'form' | 'error' | 'success'
// Initial state a design-review frame or state chip opens a screen in.
type CreatedCase = { subject: string; description: string; cycle: string; source: string; owner: string; paymentId?: string; id?: number }
type ReviewOpts = {
  createdCase?: CreatedCase
  workspace?: WorkspaceState; search?: string; conflict?: boolean; transfer?: boolean; missing?: boolean
  documentMode?: DocumentState; management?: ManagementState; importMode?: 'Expected' | 'Actual'; importStep?: number
  reconReady?: boolean; ruleCreate?: boolean
}

function Button({ children, kind = 'secondary', icon, onClick, disabled, type = 'button' }: {
  children: ReactNode; kind?: 'primary' | 'secondary' | 'subtle' | 'danger'; icon?: IconName
  onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit'
}) {
  return <button className={`button ${kind}`} onClick={onClick} disabled={disabled} type={type}>{icon && <Icon name={icon} size={16} />}{children}</button>
}

// Command bar item (Microsoft 365 style): subtle button with a leading icon.
function Cmd({ icon, children, onClick, disabled, pressed }: { icon: IconName; children: ReactNode; onClick?: () => void; disabled?: boolean; pressed?: boolean }) {
  return <button className={`cmd ${pressed ? 'pressed' : ''}`} onClick={onClick} disabled={disabled} aria-pressed={pressed}><Icon name={icon} size={16} />{children}</button>
}

function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger' }) {
  return <span className={`badge ${tone}`}><span className="badge-dot" />{children}</span>
}

function Notice({ tone = 'info', title, children, actions }: { tone?: 'info' | 'success' | 'warning' | 'danger'; title: string; children?: ReactNode; actions?: ReactNode }) {
  return <div className={`notice ${tone}`} role={tone === 'danger' || tone === 'warning' ? 'alert' : 'status'}><Icon name={tone === 'success' ? 'check' : tone === 'info' ? 'info' : 'warning'} size={16} /><div><strong>{title}</strong>{children && <> <span>{children}</span></>}{actions && <div className="notice-actions">{actions}</div>}</div></div>
}

// Screens that still show demonstration data have no backend behind them. Outside design review their
// controls are switched off, so nothing can report a save, transfer or import that never happened.
const PREVIEW_ONLY = !DESIGN_REVIEW

function Frozen({ children }: { children: ReactNode }) {
  return PREVIEW_ONLY ? <fieldset className="preview-only" disabled>{children}</fieldset> : <>{children}</>
}

function PreviewOnly({ children }: { children: ReactNode }) {
  return <>{PREVIEW_ONLY && <div className="preview-banner"><Notice title="Read-only preview.">This page shows demonstration data and is not connected to the backend yet, so changes cannot be saved.</Notice></div>}<Frozen>{children}</Frozen></>
}

const personaColor: Record<string, string> = { 'Mia Chen': '#4f6bed', 'Sam Lee': '#038387', 'Jordan Kim': '#8764b8', 'Alex Admin': '#ca5010' }

function Avatar({ name, size = 24 }: { name: string; size?: number }) {
  const me = useMe()
  const style = { width: size, height: size, fontSize: Math.round(size * .4) }
  if (name === 'Unassigned') return <span className="avatar empty" style={style}><Icon name="person" size={Math.round(size * .6)} /></span>
  const clean = name.replace(' (inactive)', '')
  const initials = clean.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase()
  const kind = name.includes('inactive') ? 'inactive' : clean === me ? 'me' : ''
  return <span className={`avatar ${kind}`} style={{ ...style, background: kind ? undefined : personaColor[clean] ?? '#69797e' }}>{initials}</span>
}

function Persona({ name, size = 24 }: { name: string; size?: number }) {
  const muted = name.includes('inactive') || name === 'Unassigned'
  return <span className={`persona ${muted ? 'muted' : ''}`}><Avatar name={name} size={size} /><span>{name}</span></span>
}

function PageHeader({ crumbs, eyebrow, title, description, aside, children }: {
  crumbs: { label: string; onClick?: () => void }[]; eyebrow?: ReactNode; title: ReactNode; description?: ReactNode; aside?: ReactNode; children?: ReactNode
}) {
  return <header className="page-header">
    <nav className="breadcrumb" aria-label="Breadcrumb">{crumbs.map((c, i) => <Fragment key={c.label}>{i > 0 && <Icon name="chevron" size={12} />}{c.onClick ? <button onClick={c.onClick}>{c.label}</button> : <span aria-current={i === crumbs.length - 1 ? 'page' : undefined}>{c.label}</span>}</Fragment>)}</nav>
    <div className="page-title-row"><div className="page-title">{eyebrow}<h1>{title}</h1>{description && <p>{description}</p>}</div>{aside && <div className="page-aside">{aside}</div>}</div>
    {children && <div className="command-bar" role="toolbar">{children}</div>}
  </header>
}

const cases = [
  { id: 'PAY-DEMO-014', subject: 'Above EA allowance review — Demo A', stage: 'Calculation review', owner: 'Mia Chen', blocker: 'None', cycle: '15 Aug 2025', updated: 'Today, 10:42' },
  { id: 'PAY-DEMO-013', subject: 'Additional hours adjustment — Demo B', stage: 'Evidence needed', owner: 'Sam Lee', blocker: 'Missing evidence', cycle: 'Unknown', updated: 'Today, 09:18' },
  { id: 'PAY-DEMO-012', subject: 'Above EA variance review — Demo C', stage: 'Requested', owner: 'Unassigned', blocker: 'None', cycle: '29 Aug 2025', updated: 'Yesterday' },
  { id: 'PAY-DEMO-011', subject: 'Sessional adjustment review — Demo D', stage: 'Reconciled', owner: 'A. Patel (inactive)', blocker: 'None', cycle: '01 Aug 2025', updated: '12 Aug 2025' },
  { id: 'PAY-DEMO-010', subject: 'Allowance variance — Demo E', stage: 'Calculation review', owner: 'Jordan Kim', blocker: 'Policy clarification', cycle: 'Unknown', updated: '11 Aug 2025' },
]

// App bar entries (icon above a short label, as in the Microsoft 365 app bar).
type NavItem = { label: Page; short: string; icon: IconName }
const opsNav: NavItem[] = [
  { label: 'Workspace', short: 'Workspace', icon: 'grid' },
  { label: 'Imports', short: 'Imports', icon: 'upload' },
  { label: 'Reconciliation', short: 'Reconcile', icon: 'compare' },
  { label: 'Rules', short: 'Rules', icon: 'rules' },
  { label: 'Operations metrics', short: 'Metrics', icon: 'chart' },
  { label: 'Help', short: 'Help', icon: 'help' },
]
const adminNav: NavItem[] = [{ label: 'Accounts', short: 'Accounts', icon: 'shield' }]
const managerNav: NavItem[] = [{ label: 'Management summary', short: 'Summary', icon: 'chart' }, { label: 'Help', short: 'Help', icon: 'help' }]

function Field({ label, required, hint, error, children }: { label: string; required?: boolean; hint?: string; error?: string; children: ReactNode }) {
  const generatedId = useId()
  const control = isValidElement<{ id?: string }>(children) ? children : null
  const id = control?.props.id ?? generatedId
  return <div className={`field ${error ? 'has-error' : ''}`}><FieldLabel label={label} htmlFor={id} required={required} help={hint} />{control ? cloneElement(control, { id }) : children}{error && <small className="field-error">{error}</small>}</div>
}

function Select({ id, value, defaultValue, onChange, children, disabled, label }: { id?: string; value?: string; defaultValue?: string; onChange?: (v: string) => void; children: ReactNode; disabled?: boolean; label?: string }) {
  return <select id={id} value={value} defaultValue={defaultValue} onChange={e => onChange?.(e.target.value)} disabled={disabled} aria-label={label}>{children}</select>
}

const stageTone = (stage: string) => stage === 'Reconciled' ? 'success' : stage === 'Evidence needed' ? 'warning' : stage === 'Calculation review' ? 'info' : 'neutral'
const stages = ['Requested', 'Evidence needed', 'Calculation review', 'Reconciled']
const stageIcon: Record<string, IconName> = { Requested: 'plus', 'Evidence needed': 'file', 'Calculation review': 'calculator', Reconciled: 'check' }

function Workspace({ onOpen, onNew, onReminders, variant, onRetry, initialSearch = '' }: {
  onOpen: () => void; onNew: () => void; onReminders: () => void
  variant: WorkspaceState; onRetry: () => void; initialSearch?: string
}) {
  const [search, setSearch] = useState(initialSearch)
  const [stage, setStage] = useState('All stages')
  const [blockedOnly, setBlockedOnly] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const filtered = cases.filter(c => (stage === 'All stages' || c.stage === stage) && (!blockedOnly || c.blocker !== 'None') && `${c.id} ${c.subject} ${c.owner}`.toLowerCase().includes(search.toLowerCase()))
  const blocked = cases.filter(c => c.blocker !== 'None').length
  const filtering = search !== '' || stage !== 'All stages' || blockedOnly
  const clear = () => { setSearch(''); setStage('All stages'); setBlockedOnly(false) }
  const refresh = () => { setRefreshing(true); window.setTimeout(() => setRefreshing(false), 700) }
  const state = refreshing ? 'loading' : variant
  return <div className="page">
    <PageHeader crumbs={[{ label: 'Operations' }, { label: 'Workspace' }]} title="Operations workspace" description="Track Above EA payment cases across the team.">
      <Button kind="primary" icon="plus" onClick={onNew}>New case</Button>
      <Cmd icon="bell" onClick={onReminders}>Reminders <span className="count">3</span></Cmd>
      <Cmd icon="refresh" onClick={refresh}>Refresh</Cmd>
      <span className="cmd-sep" />
      <Cmd icon="warning" pressed={blockedOnly} onClick={() => setBlockedOnly(!blockedOnly)}>Has blocker <span className="count">{blocked}</span></Cmd>
      <span className="cmd-spacer" />
      <span className="cmd-meta">Shared Operations view</span>
    </PageHeader>
    <div className="tile-grid">
      {stages.map(label => {
        const active = stage === label
        return <button className={`tile ${stageTone(label)} ${active ? 'active' : ''}`} key={label} aria-pressed={active} onClick={() => setStage(active ? 'All stages' : label)}>
          <span className="tile-icon"><Icon name={stageIcon[label]} size={18} /></span>
          <span className="tile-label">{label}</span>
          <strong>{cases.filter(c => c.stage === label).length}</strong>
          <span className="tile-link">{active ? 'Showing in list · clear' : 'Show in list'}<Icon name="chevron" size={12} /></span>
        </button>
      })}
    </div>
    <section className="surface">
      <div className="list-toolbar">
        <div><h2>Payment cases</h2><p>{filtered.length} of {cases.length} records</p></div>
        <div className="list-filters">
          <div className="searchbox"><Icon name="search" size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search Payment ID, subject or owner" aria-label="Search payment cases" /></div>
          <Select value={stage} onChange={setStage} label="Lifecycle stage"><option>All stages</option>{stages.map(s => <option key={s}>{s}</option>)}</Select>
          {filtering && <Button kind="subtle" icon="close" onClick={clear}>Clear filters</Button>}
        </div>
      </div>
      {state === 'loading' ? <div className="state-panel"><span className="spinner" /><h3>Loading payment cases</h3><p>Retrieving the shared Operations view…</p></div>
      : state === 'error' ? <div className="state-panel"><Icon name="warning" size={28} /><h3>Cases couldn’t be loaded</h3><p>Your filters are preserved. Try again when the service is available.</p><Button icon="refresh" onClick={onRetry}>Retry</Button></div>
      : filtered.length === 0 ? <div className="state-panel"><Icon name="search" size={28} /><h3>No matching cases</h3><p>Change your search or clear filters. No records were removed.</p><Button onClick={clear}>Clear filters</Button></div>
      : <div className="table-wrap"><table className="details-list"><thead><tr><th>Payment ID</th><th>Subject / description</th><th>Lifecycle stage</th><th>Owner</th><th>Blocker</th><th>Pay cycle</th><th className="sorted">Updated <Icon name="sort" size={12} /></th><th /></tr></thead><tbody>
        {filtered.map(c => <tr key={c.id} className="clickable" onClick={onOpen}>
          <td><button className="link mono" onClick={e => { e.stopPropagation(); onOpen() }}>{c.id}</button></td><td><strong>{c.subject}</strong></td>
          <td><Badge tone={stageTone(c.stage)}>{c.stage}</Badge></td>
          <td><Persona name={c.owner} /></td>
          <td>{c.blocker === 'None' ? <span className="muted-cell">None</span> : <Badge tone="danger">{c.blocker}</Badge>}</td>
          <td className={c.cycle === 'Unknown' ? 'unknown' : ''}>{c.cycle}</td><td>{c.updated}</td><td className="row-chevron"><Icon name="chevron" size={16} /></td>
        </tr>)}
      </tbody></table></div>}
      <div className="table-footer"><span>Rows per page: 10</span><span>1–{filtered.length} of {filtered.length}</span><button disabled aria-label="Previous page">‹</button><button disabled aria-label="Next page">›</button></div>
    </section>
  </div>
}

type SubmitProblem = { tone: 'danger' | 'warning' | 'info'; title: string; text: string; action?: 'new-submission' } | null
type Done = { paymentId: string; stage: string; owner: string; cycle: string; replayed: boolean; source: string; id?: number; subject?: string }

// Maps a failed creation to what the user sees and whether the same submission ID is safe to reuse.
function creationProblem(error: unknown): { problem: SubmitProblem; fields: Record<string, string> } {
  const retry = (title: string): SubmitProblem => ({ tone: 'warning', title, text: 'Your entries are kept. Choose Create case again: it reuses this submission, so it cannot create a duplicate.' })
  if (error instanceof NetworkError) return { problem: retry('The service could not be reached.'), fields: {} }
  if (error instanceof ApiError) {
    if (error.code === 'VALIDATION_ERROR') return { problem: { tone: 'danger', title: 'Check the highlighted fields.', text: 'Your entries are kept and no case was created.' }, fields: formFieldErrors(error) }
    if (error.code === 'IDEMPOTENCY_KEY_REUSED') return { problem: { tone: 'warning', title: 'This submission was already used with different details.', text: 'Nothing was changed. Start a new submission to create these details as a separate payment case.', action: 'new-submission' }, fields: {} }
    if (error.code === 'FORBIDDEN') return { problem: { tone: 'danger', title: 'Your account cannot create cases.', text: 'Creating a case needs Operations access. Access is assigned by the system maintainer; ask your Supervisor to request it.' }, fields: {} }
    if (error.code === 'CSRF_FAILED' || error.code === 'ORIGIN_DENIED') return { problem: { tone: 'danger', title: 'The request was not accepted.', text: 'Sign out and sign in again, then retry. Your draft is kept in this browser.' }, fields: {} }
    if (error.status >= 500) return { problem: retry('The case may not have been saved.'), fields: {} }
    return { problem: { tone: 'danger', title: 'The case could not be created.', text: error.requestId ? `Try again. If it keeps failing, quote reference ${error.requestId}.` : 'Try again.' }, fields: {} }
  }
  return { problem: { tone: 'danger', title: 'The case could not be created.', text: 'Try again.' }, fields: {} }
}

function NewCase({ onClose, onCreated, initialState = 'form' }: { onClose: () => void; onCreated: (record: CreatedCase) => void; initialState?: NewCaseState }) {
  const auth = useOptionalAuth()
  const me = useMe()
  const userId = auth?.identity?.user.id ?? 'design-review'
  const [initial] = useState(() => { const draft = DESIGN_REVIEW ? null : loadDraft(userId); return draft && hasContent(draft.values) ? draft : null })
  const [form, setForm] = useState<CaseFormValues>(() => initial?.values ?? (initialState === 'form' ? emptyCaseForm : { ...emptyCaseForm, subject: 'Above EA allowance review — Demo A', description: initialState === 'success' ? 'Review the allowance variance for August.' : '', business_reference: initialState === 'success' ? 'SOW-DEMO-014' : '' }))
  const submissionId = useRef(initial?.submissionId ?? newSubmissionId())
  const [restored, setRestored] = useState(!!initial)
  const [showErrors, setShowErrors] = useState(initialState === 'error')
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<SubmitProblem>(null)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState<Done | null>(initialState === 'success' ? { paymentId: 'PAY-DEMO-015', stage: 'Requested', owner: me, cycle: '', replayed: false, source: 'SOW-DEMO-014' } : null)

  const dialogRef = useRef<HTMLFormElement>(null)
  useDialogFocus(dialogRef, () => { if (!saving) onClose() })
  useEffect(() => { if (done) dialogRef.current?.querySelector<HTMLElement>('.panel-footer button')?.focus() }, [done])
  const clientErrors = validateCaseForm(form)
  const errorOf = (key: keyof CaseFormValues) => serverErrors[key] ?? (showErrors ? clientErrors[key] : undefined)
  // Only the title and description are needed; the rest sits in a section that opens by itself when it holds a value or an error.
  const [extraOpen, setExtraOpen] = useState(() => hasOptionalContent(form))
  const extraShown = extraOpen || OPTIONAL_FIELDS.some(key => errorOf(key))

  // Keep the form in this browser so an expired session does not lose it. Nothing is stored once saved.
  useEffect(() => {
    if (DESIGN_REVIEW || done) return
    if (hasContent(form)) saveDraft({ userId, values: form, submissionId: submissionId.current })
    else clearDraft()
  }, [form, done, userId])

  const set = (key: keyof CaseFormValues, value: string) => {
    setForm(current => ({ ...current, [key]: value }))
    setServerErrors(current => { if (!(key in current)) return current; const { [key]: _removed, ...rest } = current; return rest })
    setProblem(null)
  }
  const discard = () => { clearDraft(); onClose() }
  const startNewSubmission = () => { submissionId.current = newSubmissionId(); setProblem(null) }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (saving) return
    setShowErrors(true)
    setProblem(null)
    if (hasErrors(validateCaseForm(form))) { requestAnimationFrame(() => dialogRef.current?.querySelector<HTMLElement>('.has-error input, .has-error textarea')?.focus()); return }
    if (DESIGN_REVIEW) { setSaving(true); window.setTimeout(() => { setSaving(false); setDone({ paymentId: 'PAY-DEMO-015', stage: 'Requested', owner: me, cycle: form.expected_pay_cycle, replayed: false, source: form.business_reference.trim(), subject: form.subject.trim() }) }, 550); return }
    setSaving(true)
    try {
      const { record, replayed } = await createCase(form, submissionId.current)
      clearDraft()
      setDone({ paymentId: record.payment_id, stage: record.stage, owner: ownerLabel(record), cycle: record.expected_pay_cycle ?? '', replayed, source: record.business_reference ?? '', id: record.id, subject: record.subject })
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return // the session ended: the sign-in screen takes over and the draft is kept
      const outcome = creationProblem(error)
      setServerErrors(outcome.fields)
      setProblem(outcome.problem)
    } finally {
      setSaving(false)
    }
  }
  const open = () => done && onCreated({ subject: form.subject.trim(), description: form.description.trim(), cycle: done.cycle, source: done.source, owner: done.owner, paymentId: done.paymentId, id: done.id })

  return <div className="panel-layer" role="dialog" aria-modal="true" aria-label="New payment case" onMouseDown={e => e.target === e.currentTarget && !saving && onClose()}><form ref={dialogRef} className="panel wide" onSubmit={submit} noValidate aria-label="New payment case">
    <div className="panel-header"><h2>{done ? 'Payment case created' : 'New payment case'}</h2><button className="icon-button" type="button" onClick={onClose} disabled={saving} aria-label="Close"><Icon name="close" /></button></div>
    {done ? <div className="panel-body"><div className="created-summary"><span className="success-orb"><Icon name="check" size={20} /></span>{done.subject && <strong>{done.subject}</strong>}</div><div className="definition-list"><div><span>Stage</span><strong>{done.stage}</strong></div><div><span>Owner</span><strong><Persona name={done.owner} size={20} /></strong></div><div><span>Pay cycle</span><strong>{done.cycle || 'Not supplied'}</strong></div><div><span>Payment ID</span><strong className="mono">{done.paymentId}</strong></div></div>{done.replayed && <Notice tone="info" title="Already saved.">This submission had been saved earlier, so the original case is shown. No duplicate was created.</Notice>}</div>
    : <fieldset className="panel-body new-case-fields" disabled={saving}>
      {restored && <Notice tone="info" title="Draft restored." actions={<Button kind="subtle" onClick={() => { setForm(emptyCaseForm); setRestored(false); clearDraft(); startNewSubmission() }}>Discard draft</Button>} />}
      {problem && <Notice tone={problem.tone} title={problem.title} actions={problem.action === 'new-submission' ? <Button onClick={startNewSubmission}>Start a new submission</Button> : undefined}>{problem.text}</Notice>}
      <div className="form-section"><h3>Case details</h3><div className="form-stack">
        <Field label="Subject" required error={errorOf('subject')}><input autoFocus value={form.subject} maxLength={LIMITS.subject} onChange={e => set('subject', e.target.value)} /></Field>
        <Field label="Description" required error={errorOf('description')}><textarea rows={3} value={form.description} maxLength={LIMITS.description} onChange={e => set('description', e.target.value)} /></Field>
        <div className="creation-owner"><Icon name="person" size={17} /><span>Assigned to <strong>{me}</strong></span></div>
      </div></div>
      <div className="form-section">
        <button type="button" className={`expander ${extraShown ? 'open' : ''}`} aria-expanded={extraShown} onClick={() => setExtraOpen(open => !open)}><Icon name="chevron" size={16} />Additional information <small>Optional — can be added later</small></button>
        {extraShown && <div className="form-stack">
          <Field label="Engagement or SOW reference" hint="Payments under the same engagement share this reference." error={errorOf('business_reference')}><input value={form.business_reference} maxLength={LIMITS.business_reference} onChange={e => set('business_reference', e.target.value)} /></Field>
          <div className="form-grid two"><Field label="Approved hours" error={errorOf('approved_hours')}><input inputMode="decimal" value={form.approved_hours} onChange={e => set('approved_hours', e.target.value)} placeholder="e.g. 20" /></Field>
          <Field label="Agreed rate" error={errorOf('agreed_rate')}><input inputMode="decimal" value={form.agreed_rate} onChange={e => set('agreed_rate', e.target.value)} placeholder="e.g. 300.00" /></Field></div>
          <div className="form-grid two"><Field label="Work start date" error={errorOf('work_start_date')}><input type="date" value={form.work_start_date} onChange={e => set('work_start_date', e.target.value)} /></Field>
          <Field label="Work end date" error={errorOf('work_end_date')}><input type="date" value={form.work_end_date} onChange={e => set('work_end_date', e.target.value)} /></Field></div>
          <div className="form-grid two"><Field label="Pay cycle" hint="Unknown is valid" error={errorOf('expected_pay_cycle')}><input value={form.expected_pay_cycle} onChange={e => set('expected_pay_cycle', e.target.value)} placeholder="e.g. 15 Aug 2025" /></Field>
          <Field label="PS code" error={errorOf('ps_code')}><input value={form.ps_code} onChange={e => set('ps_code', e.target.value)} /></Field></div>
          <Field label="Chartfield" error={errorOf('chartfield')}><input value={form.chartfield} onChange={e => set('chartfield', e.target.value)} /></Field>
        </div>}
      </div>
    </fieldset>}
    <div className="panel-footer">{done ? <><Button kind="primary" icon="arrow" onClick={open}>Open case</Button><Button onClick={onClose}>Back to workspace</Button></> : <><Button kind="primary" icon="plus" type="submit" disabled={saving}>{saving ? 'Creating…' : 'Create case'}</Button><Button onClick={discard} disabled={saving}>Discard draft</Button><span className="draft-hint">Closing keeps your draft</span></>}</div>
  </form></div>
}

function CaseDetail({ onBack, onTab, initialTab = 'Overview', opts = {} }: { onBack: () => void; onTab?: (tab: CaseTab) => void; initialTab?: CaseTab; opts?: ReviewOpts }) {
  const [tab, setTab] = useState<CaseTab>(initialTab)
  const [saved, setSaved] = useState(false)
  const [conflict, setConflict] = useState(!!opts.conflict)
  const [dirty, setDirty] = useState(!!opts.conflict)
  const [transfer, setTransfer] = useState(!!opts.transfer)
  const [owner, setOwner] = useState(opts.createdCase?.owner ?? 'Mia Chen')
  const created = opts.createdCase
  const caseId = created ? (created.paymentId ?? 'PAY-DEMO-015') : 'PAY-DEMO-014'
  const currentStage = created ? 'Requested' : 'Calculation review'
  const tabs: { label: CaseTab; icon: IconName; count?: number }[] = [
    { label: 'Overview', icon: 'file' }, { label: 'Calculation', icon: 'calculator' }, { label: 'Documents', icon: 'file', count: 2 },
    { label: 'History', icon: 'history', count: 4 }, { label: 'Comments', icon: 'comment' },
  ]
  const select = (t: CaseTab) => { setTab(t); setSaved(false); onTab?.(t) }
  return <div className="page detail-page">
    <PageHeader crumbs={[{ label: 'Workspace', onClick: onBack }, { label: caseId }]}
      eyebrow={<div className="case-id"><span className="mono">{caseId}</span><Badge tone={stageTone(currentStage)}>{currentStage}</Badge></div>}
      title={created?.subject ?? "Above EA allowance review — Demo A"} description="Case details and activity."
      aside={dirty && <span className="dirty-pill"><Icon name="info" size={14} />Unsaved changes</span>}>
      <Button kind="primary" icon="save" disabled={PREVIEW_ONLY || !dirty || conflict} onClick={() => { setSaved(true); setDirty(false) }}>Save changes</Button>
      <Cmd icon="person" disabled={PREVIEW_ONLY} onClick={() => setTransfer(true)}>Transfer responsibility</Cmd>
      <Cmd icon="comment" onClick={() => select('Comments')}>Comment</Cmd>
      <Cmd icon="calculator" onClick={() => select('Calculation')}>Calculation</Cmd>
    </PageHeader>
    {PREVIEW_ONLY && <Notice title="Read-only preview.">{created ? `${caseId} is saved. ` : ''}This screen shows demonstration data and does not load or change saved cases yet, so editing, comments and transfers are switched off.</Notice>}
    {saved && <Notice tone="success" title="Changes saved.">The case details have been updated.</Notice>}
    {conflict && <Notice tone="warning" title="Another colleague updated this case." actions={<><Button onClick={() => setConflict(false)}>Reload and compare</Button><Button kind="primary" onClick={() => setConflict(false)}>Reconcile draft</Button></>}>Your draft is preserved. Review the newer values before deciding what to keep.</Notice>}
    <div className="property-strip"><div><span>Stage</span><strong>{currentStage}</strong></div><div><span>Owner</span><strong><Persona name={owner} size={20} /></strong></div><div><span>Blocker</span><strong>None</strong></div><div><span>Pay cycle</span><strong>{created ? created.cycle || 'Unknown' : '15 Aug 2025'}</strong></div><div><span>Last updated</span><strong>Today, 10:42</strong></div></div>
    <div className="pivot" role="tablist">{tabs.map(t => <button key={t.label} role="tab" aria-selected={tab === t.label} className={tab === t.label ? 'active' : ''} onClick={() => select(t.label)}><Icon name={t.icon} size={16} />{t.label}{t.count !== undefined && <span className="tab-count">{t.count}</span>}</button>)}</div>
    <Frozen>
      {tab === 'Overview' && <Overview created={created} onEdit={() => { setDirty(true); setSaved(false) }} />}
      {tab === 'Calculation' && <Calculation initialMissing={opts.missing} />}
      {tab === 'Documents' && <Documents initialMode={opts.documentMode ?? 'suggestions'} />}
      {tab === 'History' && <History />}
      {tab === 'Comments' && <Comments />}
    </Frozen>
    {transfer && <Transfer owner={owner} onCancel={() => setTransfer(false)} onTransfer={v => { setOwner(v); setTransfer(false); setSaved(true) }} />}
  </div>
}

function Overview({ onEdit, created }: { onEdit: () => void; created?: CreatedCase }) {
  const me = useMe()
  return <div className="detail-grid"><section className="surface padded" onInput={onEdit}><div className="card-title"><div><h2>Case information</h2><p>Editable fields permitted for Operations users.</p></div></div><div className="form-grid">
    <Field label="Subject" required><input defaultValue={created?.subject ?? "Above EA allowance review — Demo A"} /></Field>
    <Field label="Lifecycle stage"><Select defaultValue={created ? "Requested" : "Calculation review"}>{stages.map(s => <option key={s}>{s}</option>)}</Select></Field>
    <Field label="Description"><textarea rows={4} defaultValue={created?.description ?? "Review the allowance variance for August."} /></Field>
    <Field label="Blocker" hint="Independent of lifecycle stage."><Select defaultValue="None"><option>None</option><option>Missing evidence</option><option>Policy clarification</option></Select></Field>
  </div><div className="section-divider" /><h3>External outcome</h3><div className="form-grid"><Field label="Outcome"><Select defaultValue="Not recorded"><option>Not recorded</option><option>Confirmed externally</option><option>Further review required</option></Select></Field><Field label="Evidence reference"><input placeholder="Add authenticated evidence reference" /></Field></div></section>
    <aside className="surface padded activity"><div className="card-title"><div><h2>At a glance</h2></div></div><div className="definition-list"><div><span>Created</span><strong>{created ? 'Just now' : '08 Aug 2025, 09:24'}</strong></div><div><span>Created by</span><strong><Persona name={created ? me : "Jordan Kim"} size={20} /></strong></div><div><span>Source reference</span><strong>{created ? created.source || 'Not provided' : 'Demo Aug 2025'}</strong></div><div><span>Access</span><strong>Shared Operations</strong></div></div></aside>
  </div>
}

function Calculation({ initialMissing }: { initialMissing?: boolean }) {
  const [version, setVersion] = useState(2)
  const [hours, setHours] = useState(initialMissing ? '' : '5.5')
  const [rate, setRate] = useState('42.75')
  const [eaRate, setEaRate] = useState('40.00')
  const [applicableDate, setApplicableDate] = useState('2025-08-15')
  const [expanded, setExpanded] = useState(true)
  const [saved, setSaved] = useState({ version: 2, agreed: 235.13, base: 220, above: 15.13, hours: '5.5', rate: '42.75', eaRate: '40.00', date: '2025-08-15', rule: 'DEMO-ALLOWANCE v3' })
  const [previous, setPrevious] = useState([{ version: 1, agreed: 228, base: 220, above: 8, hours: '5.5', rate: '41.4545', eaRate: '40.00', date: '2025-08-12', rule: 'DEMO-ALLOWANCE v2' }])
  const inputsComplete = Boolean(hours.trim() && rate.trim() && eaRate.trim() && applicableDate)
  const inputsValid = inputsComplete && [hours, rate, eaRate].every(v => Number.isFinite(Number(v)) && Number(v) > 0)
  const amount = inputsValid ? Math.round(Number(hours) * Number(rate) * 100) / 100 : null
  const base = inputsValid ? Math.round(Number(hours) * Number(eaRate) * 100) / 100 : null
  const above = amount !== null && base !== null ? Math.round((amount - base) * 100) / 100 : null
  const reviewRequired = !inputsValid || above === null || above <= 0
  const previewChanged = hours !== saved.hours || rate !== saved.rate || eaRate !== saved.eaRate || applicableDate !== saved.date
  const money = (value: number | null) => value === null ? 'Unknown' : `$${value.toFixed(2)}`
  const recalculate = () => {
    if (reviewRequired || amount === null || base === null || above === null) return
    setPrevious(values => [saved, ...values])
    setSaved({ version: version + 1, agreed: amount, base, above, hours, rate, eaRate, date: applicableDate, rule: 'DEMO-ALLOWANCE v3' })
    setVersion(value => value + 1)
  }
  return <div className="detail-grid calc-layout"><section className="surface padded"><div className="card-title"><div><h2>Expected amount breakdown</h2><p>Review the inputs and component amounts.</p></div><Badge tone={reviewRequired ? 'warning' : 'info'}>{reviewRequired ? 'Review required' : previewChanged ? 'Unsaved preview' : `Result v${version}`}</Badge></div>
    <div className="comparison"><div><span>Agreed amount</span><strong>{money(amount)}</strong><small>Hours × agreed rate</small></div><div><span>Base EA</span><strong>{money(base)}</strong><small>Hours × EA rate</small></div><div className="variance"><span>Above EA difference</span><strong>{money(above)}</strong><small>Agreed − Base EA · AUD</small></div></div>
    <button className={`expander ${expanded ? 'open' : ''}`} onClick={() => setExpanded(!expanded)} aria-expanded={expanded}><Icon name="chevron" size={16} /> Inputs and formula</button>
    {expanded && <div className="calc-inputs"><div className="form-grid"><Field label="Hours" required error={!hours ? 'Enter the hours to calculate.' : undefined}><input value={hours} onChange={e => setHours(e.target.value)} inputMode="decimal" /></Field><Field label="Agreed rate" required><input value={rate} onChange={e => setRate(e.target.value)} inputMode="decimal" /></Field><Field label="EA rate" required><input value={eaRate} onChange={e => setEaRate(e.target.value)} inputMode="decimal" /></Field><Field label="Applicable date" required><input type="date" value={applicableDate} onChange={e => setApplicableDate(e.target.value)} /></Field></div><div className="formula"><span>Formula</span><code>agreed = hours × agreed rate; Base EA = hours × EA rate; Above EA = agreed − Base EA</code><small>Rounded to the nearest $0.01.</small></div><div className="definition-list horizontal"><div><span>Rule version</span><strong>DEMO-ALLOWANCE v3</strong></div><div><span>Validation status</span><strong>Pending review</strong></div><div><span>Prior result</span><strong>v{previous[0].version} · {money(previous[0].agreed)}</strong></div></div></div>}
    {reviewRequired && <Notice tone="warning" title="Review required.">Check missing inputs and any zero or negative Above EA difference.</Notice>}
    <div className="surface-actions"><span>Explicit recalculation creates a new result version and retains earlier inputs and results.</span><Button kind="primary" icon="refresh" disabled={reviewRequired} onClick={recalculate}>Recalculate</Button></div>
  </section><aside className="surface padded"><div className="card-title"><div><h2>Result history</h2></div></div><div className="timeline"><div className="current"><b>v{saved.version}</b><span>{money(saved.agreed)} agreed · {money(saved.base)} Base EA · {money(saved.above)} Above EA</span><small>{saved.hours} hours · rates {saved.rate} / {saved.eaRate} · {saved.date} · {saved.rule}</small></div>{previous.map((result, i) => <div key={`${result.version}-${i}`}><b>v{result.version}</b><span>{money(result.agreed)} agreed · {money(result.base)} Base EA · {money(result.above)} Above EA</span><small>{result.hours} hours · rates {result.rate} / {result.eaRate} · {result.date} · {result.rule}</small></div>)}<div><b>Unsuccessful attempt — missing input</b><span>—</span><small>No result version · 8 Aug</small></div></div></aside></div>
}

function Documents({ initialMode }: { initialMode: DocumentState }) {
  const [mode, setMode] = useState<DocumentState>(initialMode)
  const [confirmed, setConfirmed] = useState(false)
  return <div className="documents-layout"><section className="surface document-list"><div className="card-title"><div><h2>Documents</h2></div><button className="icon-button" aria-label="Add reference" title="Add reference"><Icon name="plus" /></button></div><button className="document-item active"><Icon name="file" /><span><strong>Demo allowance evidence.pdf</strong><small>Reference v2 · added 12 Aug · 2 pages</small><Badge tone="success">Available</Badge></span></button><button className="document-item"><Icon name="file" /><span><strong>Prior evidence reference</strong><small>Reference v1 · retained</small></span></button></section>
    <section className="surface preview"><div className="card-title"><div><h2>Online preview</h2></div><Badge tone="neutral">DEMO</Badge></div><div className="paper"><div className="paper-head">ALLOWANCE EVIDENCE</div><h3>Allowance record</h3><p><strong>Sample SOW · August 2025</strong></p><p>Approved work: 5.5 hours at $42.75 per hour. The agreed allowance is $235.13 for the 15 August pay cycle.</p><div className="evidence-highlight"><span>Hours</span><strong>5.5</strong></div><div className="evidence-highlight"><span>Amount</span><strong>$235.13</strong></div></div></section>
    <aside className="surface suggestions"><div className="card-title"><div><h2>Extraction suggestions</h2><p>Compare each proposal with source evidence.</p></div></div>
      {mode === 'failure' ? <div className="state-panel small"><Icon name="warning" /><h3>Extraction failed</h3><p>Case values were preserved. Retry or enter values manually.</p><Button icon="refresh" onClick={() => setMode('suggestions')}>Retry</Button><Button>Manual entry</Button></div>
      : mode === 'unavailable' ? <div className="suggestions-body"><Notice tone="warning" title="Processing unavailable.">Enter the values manually or try again later.</Notice></div>
      : <><label className="suggestion-row"><input type="checkbox" defaultChecked /><span><strong>Hours</strong><small>5.5 · page 1, highlighted</small></span><input defaultValue="5.5" aria-label="Hours value" /></label><label className="suggestion-row"><input type="checkbox" defaultChecked /><span><strong>Amount</strong><small>$235.13 · page 1, highlighted</small></span><input defaultValue="235.13" aria-label="Amount value" /></label><Button kind="primary" disabled={confirmed} onClick={() => setConfirmed(true)}>{confirmed ? 'Selected suggestions confirmed' : 'Confirm selected suggestions'}</Button></>}
    </aside>
  </div>
}

function History() {
  const rows = [
    ['Today, 10:42', 'Mia Chen', 'Lifecycle stage', 'Requested', 'Calculation review'],
    ['12 Aug 2025, 15:06', 'Jordan Kim', 'Owner', 'Jordan Kim', 'Mia Chen'],
    ['12 Aug 2025, 14:51', 'Mia Chen', 'Expected amount', '$228.00 · v1', '$235.13 · v2'],
    ['08 Aug 2025, 09:24', 'System (demo)', 'Case created', '—', 'PAY-DEMO-014'],
  ]
  return <section className="surface"><div className="list-toolbar"><div><h2>Read-only history</h2><p>Recorded case changes.</p></div></div><table className="details-list"><thead><tr><th>Timestamp</th><th>Actor</th><th>Field / event</th><th>Previous value</th><th>New value</th></tr></thead><tbody>{rows.map(r => <tr key={r.join('')}><td className="mono subtle">{r[0]}</td><td>{r[1].startsWith('System') ? r[1] : <Persona name={r[1]} />}</td><td><strong>{r[2]}</strong></td><td className="muted-cell">{r[3]}</td><td>{r[4]}</td></tr>)}</tbody></table></section>
}

function Comments() {
  const [comment, setComment] = useState('')
  const [posted, setPosted] = useState(false)
  const [withdrawn, setWithdrawn] = useState(false)
  return <div className="detail-grid"><section className="surface padded"><div className="card-title"><div><h2>Comments</h2></div></div><div className="comment"><Avatar name="Mia Chen" size={32} /><div><div><strong>Mia Chen</strong><span>Today, 09:54 · edited 10:02</span></div><p className={withdrawn ? 'withdrawn' : ''}>{withdrawn ? 'Comment withdrawn by author.' : 'Reviewed the hours against evidence reference v2. Ready for calculation review.'}</p><small>Earlier version retained in history: “Reviewed the hours.”</small><div className="comment-actions"><button>Correct</button><button onClick={() => setWithdrawn(true)}>Withdraw</button></div></div></div>{posted && <div className="comment"><Avatar name="Jamie Davis" size={32} /><div><div><strong>Jamie Davis</strong><span>Just now</span></div><p>{comment}</p></div></div>}</section><aside className="surface padded"><div className="card-title"><div><h2>Add comment</h2></div></div><Field label="Comment"><textarea rows={5} value={comment} onChange={e => setComment(e.target.value)} placeholder="Add operational context…" /></Field><Button kind="primary" disabled={!comment || posted} onClick={() => setPosted(true)}>{posted ? 'Comment added' : 'Add comment'}</Button></aside></div>
}

function Dialog({ eyebrow, title, description, onClose, children, footer, busy = false }: { busy?: boolean; eyebrow?: string; title: string; description?: string; onClose: () => void; children: ReactNode; footer: ReactNode }) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, () => { if (!busy) onClose() })
  return <div className="modal-layer" onMouseDown={e => e.target === e.currentTarget && !busy && onClose()}><div ref={dialogRef} className="modal" role="dialog" aria-modal="true" aria-label={title}><div className="modal-header"><div>{eyebrow && <span className="eyebrow">{eyebrow}</span>}<h2>{title}</h2>{description && <p>{description}</p>}</div><button className="icon-button" disabled={busy} onClick={onClose} aria-label="Close"><Icon name="close" /></button></div><div className="modal-body">{children}</div><div className="modal-actions">{footer}</div></div></div>
}

function Transfer({ owner, onCancel, onTransfer }: { owner: string; onCancel: () => void; onTransfer: (v: string) => void }) {
  const [next, setNext] = useState('Jordan Kim')
  const [reason, setReason] = useState('')
  return <Dialog eyebrow="Authorized capability" title="Transfer responsibility" onClose={onCancel} footer={<><Button kind="primary" disabled={!reason || next.includes('inactive')} onClick={() => onTransfer(next)}>Transfer</Button><Button onClick={onCancel}>Cancel</Button></>}>
    <div className="definition-list"><div><span>Current owner</span><strong><Persona name={owner} size={20} /></strong></div></div>
    <Field label="New owner" required><Select value={next} onChange={setNext}><option>Jordan Kim</option><option>Sam Lee</option><option>A. Patel (inactive)</option></Select></Field>
    {next.includes('inactive') && <Notice tone="warning" title="Inactive account.">An inactive owner can retain historical attribution but cannot receive new responsibility.</Notice>}
    <Field label="Reason" required><textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="Why is this transfer needed?" /></Field>
  </Dialog>
}

function Imports({ initialMode = 'Expected', initialStep = 1 }: { initialMode?: 'Expected' | 'Actual'; initialStep?: number }) {
  const [mode, setMode] = useState<'Expected' | 'Actual'>(initialMode)
  const [step, setStep] = useState(initialStep)
  const rows = mode === 'Expected'
    ? [['DEMO-OBL-014', 'Demo A', '$235.13', 'Valid'], ['DEMO-OBL-015', 'Demo B', '$184.00', 'Valid'], ['—', 'Demo C', '$96.50', 'Missing reference']]
    : [['ACT-DEMO-91', 'Demo A', '$235.13', 'Valid'], ['ACT-DEMO-92', 'Demo B', '$160.00', 'Valid'], ['ACT-DEMO-93', 'Demo X', '$72.00', 'Unmatched']]
  const invalid = rows.filter(r => r[3] === 'Missing reference').length
  return <div className="page"><PageHeader crumbs={[{ label: 'Operations' }, { label: 'Payment data' }, { label: 'Imports' }]} title="Imports" description="Preview and validate payment data before importing." />
    <div className="pivot" role="tablist">{(['Expected', 'Actual'] as const).map(m => <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'active' : ''} onClick={() => { setMode(m); setStep(1) }}><Icon name={m === 'Expected' ? 'calendar' : 'upload'} size={16} />{m === 'Expected' ? 'Expected obligations' : 'Actual payments'}</button>)}</div>
    <p className="mode-note">{mode === 'Expected' ? 'Create or update expected payment obligations.' : 'Import individual payment rows for reconciliation.'}</p>
    <section className="surface import-panel">
      <ol className="stepper">{['Choose sample', 'Preview', 'Resolve validation', 'Confirm', 'Result'].map((s, i) => <li className={step === i + 1 ? 'active' : step > i + 1 ? 'done' : ''} key={s}><span>{step > i + 1 ? <Icon name="check" size={13} /> : i + 1}</span><b>{s}</b></li>)}</ol>
      {step === 1 ? <><div className="sample-file"><span className="file-tile"><Icon name="file" size={22} /></span><div><h2>{mode} — August 2025 demo sample.csv</h2><p>Period 01–15 Aug 2025 · coverage: Cohort A–C</p></div><Badge tone="info">Sample</Badge></div></>
      : step === 5 ? <div className="result-state"><div className="success-orb"><Icon name="check" /></div><h2>{mode} import confirmed</h2><p>{mode === 'Expected' ? '2 obligations created or updated; 1 invalid row rejected safely.' : '3 individual actual-payment rows retained and ready for reconciliation. No cases were created.'}</p><div className="result-metrics"><div><span>Accepted</span><strong>{mode === 'Expected' ? 2 : 3}</strong></div><div><span>Rejected</span><strong>{invalid}</strong></div><div><span>Total accepted</span><strong>{mode === 'Expected' ? '$419.13' : '$467.13'}</strong></div></div></div>
      : <><div className="card-title"><div><h2>{step === 2 ? 'Preview rows' : step === 3 ? 'Resolve validation' : 'Confirm import'}</h2><p>Source and period context will be retained with every accepted row.</p></div><Badge tone={invalid ? 'warning' : 'success'}>{invalid ? `${invalid} blocking issue` : 'Ready'}</Badge></div><table className="details-list bordered"><thead><tr><th>Source reference</th><th>Subject</th><th>Amount</th><th>Validation</th></tr></thead><tbody>{rows.map((r, ri) => <tr key={ri}>{r.map((v, i) => <td key={i} className={i === 0 ? 'mono' : ''}>{i === 3 ? <Badge tone={v === 'Valid' ? 'success' : v === 'Unmatched' ? 'warning' : 'danger'}>{v}</Badge> : v}</td>)}</tr>)}</tbody></table>{step === 3 && invalid > 0 && <Notice tone="warning" title="One row will be excluded.">The missing source reference is required. Correct the row or confirm the other valid rows only.</Notice>}</>}
      <div className="surface-actions"><Button disabled={step === 1} onClick={() => setStep(s => Math.max(1, s - 1))}>Back</Button>{step < 5 && <Button kind="primary" icon="arrow" onClick={() => setStep(s => s + 1)}>{step === 4 ? 'Confirm import' : step === 3 && invalid ? `Continue with ${rows.length - invalid} valid rows` : 'Continue'}</Button>}</div>
    </section>
  </div>
}

function Reconciliation({ initialReady }: { initialReady?: boolean }) {
  const [reason, setReason] = useState(initialReady ? 'Reviewed both instalments against expected result v2 and confirmed complete period coverage.' : '')
  const [evidence, setEvidence] = useState(initialReady ? 'August actual demo import · ACT-DEMO-92 and ACT-DEMO-94' : '')
  const [resolved, setResolved] = useState(Boolean(initialReady))
  const [confirmed, setConfirmed] = useState(false)
  const canResolve = reason.trim().length > 8 && evidence.trim().length > 0
  const ready = resolved && canResolve
  return <div className="page"><PageHeader crumbs={[{ label: 'Operations' }, { label: 'Payment data' }, { label: 'Reconciliation' }]} title="Reconciliation" description="Review payment matches, coverage and exceptions." aside={<Badge tone={resolved ? 'success' : 'warning'}>{confirmed ? 'Reconciled' : resolved ? 'No blocking exceptions' : '2 blocking exceptions'}</Badge>} />
    <div className="recon-grid"><section className="surface padded"><div className="card-title"><div><h2>PAY-DEMO-014 · Allocation</h2><p>Expected result v2 · coverage 15 Aug 2025 cycle</p></div><Badge tone={resolved ? 'success' : 'info'}>{confirmed ? 'Reconciled' : resolved ? 'Complete coverage' : 'Pending'}</Badge></div><div className="comparison"><div><span>Expected</span><strong>$235.13</strong><small>Result v2</small></div><Icon name="compare" size={22} /><div><span>Allocated actual</span><strong>{resolved ? '$235.13' : '$160.00'}</strong><small>{resolved ? '2 reviewed instalments' : '1 retained instalment'}</small></div><div className="variance"><span>Variance</span><strong>{resolved ? '$0.00' : '$75.13'}</strong><small>{resolved ? 'Complete reviewed coverage' : 'Partial coverage'}</small></div></div><h3>Candidate actual rows</h3><table className="details-list bordered"><thead><tr><th className="check-col" /><th>Actual row</th><th>Amount</th><th>Coverage</th><th>Status</th></tr></thead><tbody><tr><td><input type="checkbox" checked readOnly aria-label="Allocate ACT-DEMO-92" /></td><td className="mono">ACT-DEMO-92</td><td>$160.00</td><td>15 Aug cycle</td><td><Badge tone={resolved ? 'success' : 'warning'}>{resolved ? 'Reviewed' : 'Partial'}</Badge></td></tr>{resolved && <tr><td><input type="checkbox" checked readOnly aria-label="Allocate ACT-DEMO-94" /></td><td className="mono">ACT-DEMO-94</td><td>$75.13</td><td>15 Aug cycle</td><td><Badge tone="success">Reviewed</Badge></td></tr>}<tr><td><input type="checkbox" disabled aria-label="ACT-DEMO-93 already allocated" /></td><td className="mono">ACT-DEMO-93</td><td>$72.00</td><td className="unknown">Unknown</td><td><Badge tone="danger">Already allocated</Badge></td></tr></tbody></table><Notice tone="warning" title="Duplicate allocation prevented.">ACT-DEMO-93 belongs to another expected result and is excluded from this total.</Notice></section>
      <aside className="surface padded"><div className="card-title"><div><h2>Evidence & exceptions</h2></div></div><div className="definition-list"><div><span>Expected evidence</span><strong>Result v2 · rule v3</strong></div><div><span>Actual source</span><strong>August actual demo import</strong></div><div><span>Coverage</span><strong>{resolved ? 'Complete · reviewed' : 'Partial · Pending'}</strong></div></div><div className="form-stack"><Field label="Resolution reason" required><textarea rows={3} value={reason} placeholder="Explain the reviewed allocation and coverage…" onChange={e => setReason(e.target.value)} /></Field><Field label="Evidence reference" required><input value={evidence} onChange={e => setEvidence(e.target.value)} placeholder="Add authenticated reference" /></Field></div>{!resolved && <><Notice tone="info" title="Review the remaining evidence.">Review ACT-DEMO-94 ($75.13) and confirm period coverage.</Notice><Button disabled={!canResolve} onClick={() => setResolved(true)}>Record exception resolution</Button></>}{resolved && <Notice tone="success" title="Exceptions resolved.">Both instalments and period coverage have been reviewed.</Notice>}<div className="surface-actions"><Button kind="primary" disabled={!ready || confirmed} onClick={() => setConfirmed(true)}>{confirmed ? 'Reconciliation confirmed' : 'Confirm reconciliation'}</Button></div>{!ready && <small className="disabled-hint">Resolve blocking exceptions with a reason and evidence before confirmation.</small>}{confirmed && <Notice tone="success" title="Reconciled by Operations.">The case is now Reconciled.</Notice>}</aside>
    </div>
  </div>
}

function Rules({ initialCreating }: { initialCreating?: boolean }) {
  const [creating, setCreating] = useState(!!initialCreating)
  return <div className="page"><PageHeader crumbs={[{ label: 'Operations' }, { label: 'Configuration' }, { label: 'Rules' }]} title="Rules" description="Maintain calculation rules and versions."><Button kind="primary" icon="plus" onClick={() => setCreating(true)}>New rule version</Button><Cmd icon="history">Version history</Cmd></PageHeader>
    <p className="mode-note">Recalculate a case to apply a new rule version.</p>
    <section className="surface"><div className="list-toolbar"><div><h2>DEMO-ALLOWANCE</h2><p>Above EA calculation rule</p></div><Badge tone="success">v3 current</Badge></div><table className="details-list"><thead><tr><th>Version</th><th>Status</th><th>Formula summary</th><th>Created by</th><th>Effective date</th></tr></thead><tbody><tr><td><b>v3</b></td><td><Badge tone="success">Current</Badge></td><td>Agreed / Base EA / Above EA; nearest cent</td><td><Persona name="Mia Chen" /></td><td>12 Aug 2025</td></tr><tr><td>v2</td><td><Badge>Superseded</Badge></td><td>Hours × illustrative rate</td><td><Persona name="Jordan Kim" /></td><td>08 Aug 2025</td></tr><tr><td>v1</td><td><Badge>Archived</Badge></td><td>Initial demo formula</td><td><Persona name="Jordan Kim" /></td><td>01 Aug 2025</td></tr></tbody></table></section>
    {creating && <Dialog eyebrow="Validated draft" title="Create rule version" onClose={() => setCreating(false)} footer={<><Button kind="primary" onClick={() => setCreating(false)}>Create v4</Button><Button onClick={() => setCreating(false)}>Cancel</Button></>}><Field label="Version note" required><input defaultValue="Clarify unknown input handling" /></Field><Field label="DEMO formula" required><input defaultValue="illustrative hours × illustrative rate" /></Field><Notice tone="success" title="Validation passed.">Formula syntax and required unknown handling are valid.</Notice></Dialog>}
  </div>
}

function Metrics() {
  const [period, setPeriod] = useState('August 2025')
  const empty = period === 'July 2025'
  const tiles: [string, number, string, IconName][] = [['Cases created', 5, 'Distinct cases created in the period', 'plus'], ['Awaiting evidence', 1, 'Current stage: Evidence needed', 'file'], ['With blockers', 2, 'Independent of lifecycle stage', 'warning'], ['Reconciled', 1, 'Current stage: Reconciled', 'check']]
  return <div className="page"><PageHeader crumbs={[{ label: 'Operations' }, { label: 'Operations metrics' }]} title="Operations metrics" description="Sample cohort · workflow activity and elapsed time.">
    <Select value={period} onChange={setPeriod} label="Period"><option>August 2025</option><option>July 2025</option></Select><span className="cmd-spacer" /><span className="cmd-meta">{empty ? 'Coverage: 0 cases' : 'Coverage: 5 cases · 1 completed timeline'}</span>
  </PageHeader>
    {empty ? <div className="state-panel"><Icon name="chart" size={28} /><h3>No cases in this period</h3><p>Select August 2025 to review the sample cohort.</p></div> : <>
    <div className="metric-grid">{tiles.map(([label, n, note, icon]) => <div className="metric" key={label}><span className="tile-icon"><Icon name={icon} size={18} /></span><span>{label}</span><strong>{n}</strong><small>{note}</small></div>)}</div>
    <div className="detail-grid"><section className="surface padded"><div className="card-title"><div><h2>Recorded cycle time</h2><p>Calendar days · August sample cohort</p></div></div><div className="definition-list"><div><span>Mean request-to-paid</span><strong>9 days</strong></div><div><span>Completed timelines</span><strong>1 / 5 cases</strong></div><div><span>Open cases excluded</span><strong>4</strong></div></div><p className="muted-cell">From request creation to the recorded paid outcome. Open cases have no paid endpoint.</p><table className="details-list"><thead><tr><th>Completed stage</th><th>Mean duration</th><th>Cases</th></tr></thead><tbody>{[['Requested', '1 day'], ['Evidence needed', '2 days'], ['Calculation review', '6 days']].map(r => <tr key={r[0]}><td>{r[0]}</td><td>{r[1]}</td><td>1</td></tr>)}</tbody></table><p className="muted-cell">Stage entry → next stage entry, or recorded paid outcome for the final stage. Sample timeline: requested 1 Aug → evidence 2 Aug → calculation 4 Aug → paid 10 Aug.</p></section>
    <aside className="surface padded"><div className="card-title"><div><h2>Data quality</h2><p>5 cases in the same period</p></div></div><div className="quality-row"><div><span>Known pay cycle</span><strong>3 / 5</strong></div><div className="bar"><i style={{ width: '60%' }} /></div><small>2 unknown pay cycles</small></div><div className="quality-row"><div><span>Assigned active owner</span><strong>3 / 5</strong></div><div className="bar"><i style={{ width: '60%' }} /></div><small>1 unassigned; 1 historical inactive owner</small></div></aside></div></>}
  </div>
}

function Help() {
  return <div className="page"><PageHeader crumbs={[{ label: 'Operations' }, { label: 'Help' }]} title="Help and guidance" description="Find guidance for common Operations tasks." /><div className="help-grid"><section className="surface padded"><div className="card-title"><div><h2>Common tasks</h2></div></div>{[['Create and track a case', 'Use New case, complete required details, then open the generated Payment ID.'], ['Review a calculation', 'Open Calculation, verify the inputs and explicitly create a new result version.'], ['Import sample data', 'Choose Expected or Actual mode and review every validation result before confirmation.'], ['Reconcile evidence', 'Resolve blocking exceptions with a reason and authenticated evidence reference.']].map(([h, p]) => <div className="help-item" key={h}><span className="tile-icon"><Icon name="arrow" size={16} /></span><div><strong>{h}</strong><p>{p}</p></div></div>)}</section><section className="surface padded"><div className="card-title"><div><h2>Project handover</h2></div></div><div className="definition-list"><div><span>Data</span><strong>Sample records</strong></div><div><span>Setup</span><strong>Setup notes</strong></div><div><span>Recovery</span><strong>Refresh resets local interactions</strong></div><div><span>Validation status</span><strong>Design review pending</strong></div><div><span>Contacts</span><strong>To be confirmed by project sponsor</strong></div></div></section></div></div>
}


function ManagementSummary({ state }: { state: ManagementState }) {
  return <div className="page"><PageHeader crumbs={[{ label: 'Operations' }, { label: 'Reporting' }, { label: 'Management summary' }]} eyebrow={<span className="eyebrow">Reporting-only view</span>} title="Management summary" description="August 2025 sample cohort · 5 cases · approved aggregate scope." />{state === 'ready' ? <><div className="metric-grid three">{([['Open cases', 4, 'Aggregate only', 'grid'], ['Cases with blockers', 2, 'Aggregate only', 'warning'], ['Mean request-to-paid', 9, 'Calendar days · 1 completed; 4 open excluded', 'clock']] as [string, number, string, IconName][]).map(([label, n, note, icon]) => <div className="metric" key={label}><span className="tile-icon"><Icon name={icon} size={18} /></span><span>{label}</span><strong>{n}</strong><small>{note}</small></div>)}</div></> : <div className="state-panel large"><Icon name={state === 'denied' ? 'lock' : state === 'failure' ? 'warning' : 'chart'} size={32} /><h2>{state === 'empty' ? 'No aggregate data for this period' : state === 'failure' ? 'Summary unavailable' : 'Reporting access required'}</h2><p>{state === 'denied' ? 'Contact an administrator to review access.' : 'Try another period or retry.'}</p>{state === 'failure' && <Button icon="refresh">Retry</Button>}</div>}</div>
}

type Scope = 'sprint' | 'later' | 'conditional'
const scopeOf = (story: string): Scope => story === 'S16' ? 'conditional' : Number(story.slice(1)) <= 6 ? 'sprint' : 'later'
const scopeLabel: Record<Scope, string> = { sprint: 'Sprint 1', later: 'Later backlog', conditional: 'Conditional' }

type WireKind = 'login' | 'workspace' | 'create' | 'detail' | 'calc' | 'docs' | 'import' | 'recon' | 'rules' | 'accounts' | 'metrics' | 'summary'
type FrameState = { label: string; target: string; story?: string }
type Frame = { id: string; title: string; stories: string[]; caption: string; target: string; wire: WireKind; entry?: string; exit?: string; states: FrameState[] }
type Journey = { title: string; description: string; frames: Frame[]; links: (string | null)[] }

// Screen catalogue M01–M08 / A01–A03 from the proposal storyboard plan. Captions: actor + action + observable outcome.
const journeys: Journey[] = [
  {
    title: 'Access, find and create work',
    description: 'Ops signs in to the shared workspace, creates a payment case once and opens it.',
    links: ['Sign in', 'New case', 'Create · Open case'],
    frames: [
      { id: 'M01', title: 'Sign in', stories: ['S01'], wire: 'login', target: 'session-login', entry: 'Start',
        caption: 'Ops signs in with the demonstration account and lands in the shared workspace.',
        states: [{ label: 'Failed sign-in', target: 'session-failed' }, { label: 'Expired · draft kept', target: 'session-expired' }, { label: 'Inactive account', target: 'session-inactive', story: 'S06' }] },
      { id: 'M02', title: 'Shared payment workspace', stories: ['S03', 'S15', 'S18'], wire: 'workspace', target: 'workspace',
        caption: 'Ops filters by stage or blocker, finds a Payment ID and opens the case.',
        states: [{ label: 'Loading', target: 'workspace-loading' }, { label: 'Error · retry', target: 'workspace-error' }, { label: 'No match', target: 'workspace-empty' }, { label: 'Reminders', target: 'reminders', story: 'S15' }, { label: 'Help & handover', target: 'help', story: 'S18' }] },
      { id: 'M03', title: 'Create payment case', stories: ['S02'], wire: 'create', target: 'new-case',
        caption: 'Ops completes the required fields; one Payment ID is generated on success.',
        states: [{ label: 'Field error', target: 'new-case-error' }, { label: 'Created once', target: 'new-case-success' }] },
      { id: 'M04', title: 'Case detail & collaboration', stories: ['S04', 'S07', 'S08'], wire: 'detail', target: 'case', exit: 'Tabs open M05 and M06',
        caption: 'Ops records an external outcome, transfers responsibility and comments; history stays read-only.',
        states: [{ label: 'Edit conflict', target: 'conflict' }, { label: 'Transfer', target: 'transfer', story: 'S07' }, { label: 'History', target: 'history', story: 'S04' }, { label: 'Comments', target: 'comments', story: 'S08' }] },
    ],
  },
  {
    title: 'Check the basis, then reconcile payments',
    description: 'From a case, Ops reviews the calculation and evidence. Payment data is imported and reconciled separately.',
    links: [null, null, 'Actual rows + coverage'],
    frames: [
      { id: 'M05', title: 'Calculation and its basis', stories: ['S05'], wire: 'calc', target: 'calculation', entry: 'From M04 · Calculation tab',
        caption: 'Ops checks inputs, the DEMO formula and rule version, then recalculates into a new version.',
        states: [{ label: 'Missing input · Unknown', target: 'calculation-missing' }] },
      { id: 'M06', title: 'Online evidence & extraction', stories: ['S10', 'S11'], wire: 'docs', target: 'documents', entry: 'From M04 · Documents tab',
        caption: 'Ops previews evidence online and confirms only the extracted fields they select.',
        states: [{ label: 'Extraction failure', target: 'documents-failure' }, { label: 'Processing unavailable', target: 'documents-unavailable' }] },
      { id: 'M07', title: 'Preview and confirm import', stories: ['S09', 'S13'], wire: 'import', target: 'imports', entry: 'Nav · Imports',
        caption: 'Ops previews a sample, excludes invalid rows and confirms; nothing reconciles automatically.',
        states: [{ label: 'Validation issue', target: 'imports-validate' }, { label: 'Actual payments', target: 'imports-actual', story: 'S13' }, { label: 'Result', target: 'imports-result' }] },
      { id: 'M08', title: 'Reconciliation & exceptions', stories: ['S14'], wire: 'recon', target: 'reconciliation', exit: 'Reconciled evidence returns to M04',
        caption: 'Ops resolves blocking exceptions with a reason, then explicitly confirms reconciliation.',
        states: [{ label: 'Ready to confirm', target: 'reconciliation-ready' }] },
    ],
  },
  {
    title: 'Separate capabilities and reporting',
    description: 'Independent entry points. Each needs its own permission; none grants access to the others.',
    links: [null, null, null],
    frames: [
      { id: 'A01', title: 'Rule versions', stories: ['S12'], wire: 'rules', target: 'rules', entry: 'Nav · Rules (granted capability)',
        caption: 'A rule maintainer creates a validated version; existing results never change silently.',
        states: [{ label: 'Create version', target: 'rules-create' }] },
      { id: 'A02', title: 'Account administration', stories: ['S06'], wire: 'accounts', target: 'accounts', entry: 'Account-admin persona',
        caption: 'An account admin disables or re-enables with a reason; the last active admin is protected.',
        states: [] },
      { id: 'A03', title: 'Operations metrics', stories: ['S17'], wire: 'metrics', target: 'metrics', entry: 'Nav · Operations metrics',
        caption: 'Ops reads case counts, stage durations and request-to-paid time with period and coverage.',
        states: [] },
      { id: 'A03b', title: 'Management summary', stories: ['S16'], wire: 'summary', target: 'management', entry: 'Reporting-only persona · conditional',
        caption: 'An approved reporting-only account sees aggregates only — no case or document drill-through.',
        states: [{ label: 'Empty', target: 'management-empty' }, { label: 'Failure', target: 'management-failure' }, { label: 'Access denied', target: 'management-denied' }] },
    ],
  },
]
const frames = journeys.flatMap(j => j.frames)
const frameById = (id: string) => frames.find(f => f.id === id)!
const frameScope = (f: Frame) => { const set = new Set(f.stories.map(scopeOf)); return set.size > 1 ? 'mixed' : [...set][0] }

function StoryChip({ id }: { id: string }) {
  return <span className={`story-chip ${scopeOf(id)}`} title={scopeLabel[scopeOf(id)]}><i />{id}</span>
}

function ScopeTag({ frame }: { frame: Frame }) {
  const scope = frameScope(frame)
  return <span className={`scope-tag ${scope}`}>{scope === 'mixed' ? 'Mixed scope' : scopeLabel[scope]}</span>
}

// Low-fidelity 16:10 thumbnail of each screen, drawn with the same shell as the prototype.
function Wire({ kind }: { kind: WireKind }) {
  if (kind === 'login') return <div className="wire wire-login" aria-hidden="true"><div className="w-login-card"><span className="w-mark" /><b className="w-line w40 dark" /><b className="w-line w80" /><span className="w-input line" /><span className="w-input line" /><span className="w-btn right" /></div><span className="w-login-option" /></div>
  const nav = ({ workspace: 0, create: 0, detail: 0, calc: 0, docs: 0, import: 1, recon: 2, rules: 3, metrics: 4 } as Record<string, number>)[kind] ?? -1
  const tabs = (active: number) => <div className="w-tabs">{[0, 1, 2, 3, 4].map(n => <b key={n} className={n === active ? 'on' : ''} />)}</div>
  const head = (command = true) => <div className="w-head"><b className="w-crumb" /><b className="w-line w40 dark" />{command && <div className="w-cmd"><span className="w-btn" /><i /><i /><i /></div>}</div>
  const rows = (pills: string[]) => <div className="w-table">{pills.map((pill, i) => <div key={i}><b /><span /><em className={`w-pill ${pill}`} /><u /></div>)}</div>
  const caseHead = <>{head()}<div className="w-strip">{[0, 1, 2, 3, 4].map(n => <i key={n} />)}</div></>
  let body: ReactNode = null
  switch (kind) {
    case 'workspace': case 'create': body = <>{head()}<div className="w-cards">{['grey', 'amber', 'blue', 'green'].map(c => <i key={c} className={c} />)}</div>{rows(['blue', 'amber', 'grey', 'green'])}</>; break
    case 'detail': body = <>{caseHead}{tabs(0)}<div className="w-cols"><div className="w-panel"><span className="w-input" /><span className="w-input" /><span className="w-input tall" /></div><div className="w-panel"><b className="w-line" /><b className="w-line" /><b className="w-line w60" /><span className="w-note blue" /></div></div></>; break
    case 'calc': body = <>{caseHead}{tabs(1)}<div className="w-cols"><div className="w-panel"><div className="w-amount"><b className="w-line w40" /><strong /></div><b className="w-line" /><b className="w-line w60" /><span className="w-btn right" /></div><div className="w-panel w-timeline"><i className="on" /><i /><i /></div></div></>; break
    case 'docs': body = <>{caseHead}{tabs(2)}<div className="w-cols three"><div className="w-panel"><span className="w-doc on" /><span className="w-doc" /></div><div className="w-paper"><b className="w-line w40" /><b className="w-line" /><span className="w-hl" /><span className="w-hl" /></div><div className="w-panel"><span className="w-check" /><span className="w-check" /><span className="w-btn wide" /></div></div></>; break
    case 'import': body = <>{head(false)}{tabs(0)}<div className="w-panel"><div className="w-steps">{[0, 1, 2, 3, 4].map(n => <i key={n} className={n < 2 ? 'done' : n === 2 ? 'on' : ''} />)}</div>{rows(['green', 'green', 'red'])}<span className="w-btn right" /></div></>; break
    case 'recon': body = <>{head(false)}<div className="w-cols"><div className="w-panel"><div className="w-compare"><i /><i /><i className="amber" /></div>{rows(['amber', 'red'])}</div><div className="w-panel"><span className="w-input tall" /><span className="w-input" /><span className="w-btn wide off" /></div></div></>; break
    case 'rules': body = <>{head()}<span className="w-note blue" />{rows(['green', 'grey', 'grey'])}</>; break
    case 'accounts': body = <>{head(false)}{rows(['green', 'red'])}<div className="w-cols"><div className="w-panel"><span className="w-input tall" /><span className="w-btn" /></div><div className="w-panel"><b className="w-line" /><b className="w-line w60" /></div></div></>; break
    case 'metrics': body = <>{head()}<div className="w-cards">{[0, 1, 2, 3].map(n => <i key={n} />)}</div><div className="w-panel"><span className="w-bar" /><span className="w-bar" /></div></>; break
    case 'summary': body = <>{head(false)}<div className="w-cards three">{[0, 1, 2].map(n => <i key={n} />)}</div><span className="w-note blue" /></>; break
  }
  return <div className="wire" aria-hidden="true"><div className="w-top"><i className="w-waffle" /><b className="w-appname" /><span /><i className="w-avatar" /></div><div className="w-body"><div className="w-rail">{[0, 1, 2, 3, 4, 5].map(n => <i key={n} className={n === nav ? 'on' : ''} />)}</div><div className="w-main"><div className="w-site"><i /><b /></div>{body}</div></div>{kind === 'create' &&<div className="w-scrim"><div className="w-sheet"><b className="w-line w50 dark" /><span className="w-input" /><span className="w-input tall" /><span className="w-input" /><span className="w-input" /><div className="w-sheet-foot"><span className="w-btn" /></div></div></div>}</div>
}

function Connector({ label }: { label: string | null }) {
  return <div className={`connector ${label ? '' : 'empty'}`}>{label && <><span>{label}</span><i className="connector-line" /></>}</div>
}

function FrameCard({ frame, onOpen }: { frame: Frame; onOpen: (frame: Frame, target: string, state?: string) => void }) {
  return <article className={`frame ${frameScope(frame)}`}>
    <span className="frame-entry">{frame.entry ? <>↳ {frame.entry}</> : ' '}</span>
    <button className="frame-open" onClick={() => onOpen(frame, frame.target)} aria-label={`Open ${frame.id} ${frame.title}`}><Wire kind={frame.wire} /><span className="frame-hover">Open screen <Icon name="arrow" size={14} /></span></button>
    <div className="frame-title"><b className="mono">{frame.id}</b><h3>{frame.title}</h3></div>
    <div className="frame-stories">{frame.stories.map(s => <StoryChip key={s} id={s} />)}<ScopeTag frame={frame} /></div>
    <p className="frame-caption">{frame.caption}</p>
    {frame.states.length > 0 && <div className="frame-states">{frame.states.map(st => <button key={st.label} onClick={() => onOpen(frame, st.target, st.label)}>{st.label}{st.story && <small>{st.story}</small>}</button>)}</div>}
    {frame.exit && <span className="frame-exit"><Icon name="arrow" size={13} />{frame.exit}</span>}
  </article>
}

function ProductIdentity() {
  return <><span className="product-monogram" aria-hidden="true">EA</span><strong className="product-name">EA Tracker</strong></>
}

type HomeLink = { href: string; label: string; title: string; onClick?: (event: ReactMouseEvent<HTMLAnchorElement>) => void }
function SuiteHeader({ children, home }: { children?: ReactNode; home?: HomeLink }) {
  return <header className="suite-header">{DESIGN_REVIEW && <button className="suite-icon waffle" aria-label="App launcher" title="App launcher"><Icon name="waffle" size={20} /></button>}
    {home ? <a className="brand product-brand" href={home.href} aria-label={home.label} title={home.title} onClick={home.onClick}><ProductIdentity /></a> : <div className="brand product-brand"><ProductIdentity /></div>}{children}</header>
}

function Storyboard({ onOpen }: { onOpen: (frame: Frame, target: string, state?: string) => void }) {
  const covered = new Set(frames.flatMap(f => [...f.stories, ...f.states.flatMap(s => s.story ? [s.story] : [])]))
  const stateCount = frames.reduce((n, f) => n + f.states.length, 0)
  return <div className="page board">
      <PageHeader crumbs={[{ label: 'Operations' }, { label: 'Design review' }, { label: 'Storyboard' }]} eyebrow={<span className="eyebrow">Prototype storyboard · synthetic data</span>} title="How a payment case moves through Operations"
        description={<>Three journeys across {frames.length} screens. Arrows name the user action that leads to the next screen. Select a frame or a state to open it in review mode.</>}
        aside={<dl className="board-stats"><div><dt>Screens</dt><dd>{frames.length}</dd></div><div><dt>Review states</dt><dd>{stateCount}</dd></div><div><dt>Stories covered</dt><dd>{covered.size}/18</dd></div></dl>} />
      <p className="mode-note">Design basis: synthetic records and local interactions; DEMO calculation and matching rules await client validation. S16 is conditional. Source previews use readable synthetic evidence.</p>
      <div className="legend"><span><i className="sprint" />Sprint 1 · S01–S06</span><span><i className="later" />Later backlog · S07–S15, S17, S18</span><span><i className="conditional" />Conditional · S16</span><span><i className="mixed" />Mixed scope · frame spans Sprint 1 and backlog</span><span className="legend-note">Labels describe planned scope, not implemented production features.</span></div>
      {journeys.map((j, ji) => <section className="journey" key={j.title}>
        <div className="journey-head"><span className="journey-no">{ji + 1}</span><div><h2>{j.title}</h2><p>{j.description}</p></div></div>
        <div className="journey-row">{j.frames.map((f, i) => <Fragment key={f.id}><FrameCard frame={f} onOpen={onOpen} />{i < j.frames.length - 1 && <Connector label={j.links[i]} />}</Fragment>)}</div>
      </section>)}
  </div>
}

function ReviewBar({ frame, state, onStep, onStoryboard }: { frame: Frame; state?: string; onStep: (delta: number) => void; onStoryboard: () => void }) {
  const index = frames.indexOf(frame)
  return <div className="design-review-bar">
    <div className="review-where"><span className="review-tag">Design review</span><b className="mono">{frame.id}</b><strong>{frame.title}</strong>{frame.stories.map(s => <StoryChip key={s} id={s} />)}{state && <span className="review-state">State · {state}</span>}</div>
    <div className="review-nav"><Button kind="subtle" disabled={index === 0} onClick={() => onStep(-1)}>‹ Previous</Button><span>{index + 1} / {frames.length}</span><Button kind="subtle" disabled={index === frames.length - 1} onClick={() => onStep(1)}>Next ›</Button><Button icon="flow" onClick={onStoryboard}>Storyboard</Button></div>
  </div>
}

function PrototypeControls({ onClose, persona, setPersona, go, open, onStoryboard, onSession }: {
  onClose: () => void; persona: string; setPersona: (s: string) => void; go: (p: Page) => void
  open: (target: string) => void; onStoryboard: () => void; onSession: (s: SessionState) => void
}) {
  return <div className="panel-layer" onMouseDown={e => e.target === e.currentTarget && onClose()}><aside className="panel controls"><div className="panel-header"><div><span className="eyebrow">Design review</span><h2>Prototype controls</h2></div><button className="icon-button" onClick={onClose} aria-label="Close prototype controls"><Icon name="close" /></button></div>
    <div className="panel-body">
      <Button kind="primary" icon="flow" onClick={onStoryboard}>Open storyboard</Button>
      
      <h3>Demo persona</h3><div className="persona-options">{['Operations', 'Account administrator', 'Reporting-only manager'].map(p => <button key={p} className={persona === p ? 'active' : ''} onClick={() => { setPersona(p); if (p === 'Account administrator') open('accounts'); else if (p === 'Reporting-only manager') open('management'); else go('Workspace') }}><span className="radio" /><div><strong>{p}</strong><small>{p === 'Operations' ? 'Shared payment-case access' : p === 'Account administrator' ? 'Accounts only by default' : 'Conditional aggregate scope'}</small></div></button>)}</div>
      <h3>Workspace states</h3><div className="control-stack three"><Button onClick={() => open('workspace')}>Ready</Button><Button onClick={() => open('workspace-loading')}>Loading</Button><Button onClick={() => open('workspace-error')}>Error</Button></div>
      <h3>Case & document states</h3><div className="control-stack"><Button onClick={() => open('conflict')}>Edit conflict — draft preserved</Button><Button onClick={() => open('documents-failure')}>Extraction failure</Button><Button onClick={() => open('documents-unavailable')}>Extraction unavailable</Button></div>
      <h3>Reporting states · conditional</h3><div className="control-stack three"><Button onClick={() => open('management-empty')}>Empty</Button><Button onClick={() => open('management-failure')}>Failure</Button><Button onClick={() => open('management-denied')}>Denied</Button></div>
      <h3>Session examples</h3><div className="control-stack two"><Button onClick={() => onSession('login')}>Normal login</Button><Button onClick={() => onSession('failed')}>Failed login</Button><Button onClick={() => onSession('expired')}>Expired · draft kept</Button><Button onClick={() => onSession('inactive')}>Inactive account</Button></div>
    </div>
  </aside></div>
}

function SessionScreen({ state, bar, busy = false, notice, failures = 0, onSignIn, onReturn }: {
  state: SessionState; bar?: ReactNode; busy?: boolean; notice?: ReactNode; failures?: number
  onSignIn: (username: string, password: string) => void; onReturn: () => void
}) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [demoLogins, setDemoLogins] = useState<DemoLogin[]>([])
  const [demoUsername, setDemoUsername] = useState('')
  const loginEdited = useRef(false)
  useEffect(() => {
    if (DESIGN_REVIEW) return
    const controller = new AbortController()
    void loadDemoLogins(controller.signal).then(accounts => {
      if (controller.signal.aborted) return
      setDemoLogins(accounts)
      if (!loginEdited.current && accounts[0]) {
        setDemoUsername(accounts[0].username); setUsername(accounts[0].username); setPassword(accounts[0].password)
      }
    })
    return () => controller.abort()
  }, [])
  const chooseDemo = (value: string) => {
    loginEdited.current = true; setDemoUsername(value); setShowPassword(false)
    const selected = demoLogins.find(account => account.username === value)
    setUsername(selected?.username ?? ''); setPassword(selected?.password ?? '')
  }
  useEffect(() => { setPassword('') }, [failures]) // never keep a rejected password in the field
  const ready = username.trim() !== '' && password !== ''
  return <div className={`login-screen ${DESIGN_REVIEW ? '' : 'live-ui'}`}>{bar && <div className="login-review">{bar}</div>}
    <main className="login-card"><div className="login-brand"><ProductIdentity /></div>
      <h1>{state === 'expired' ? 'Your session ended' : state === 'inactive' ? 'Account inactive' : 'Sign in'}</h1>
      {state === 'expired' ? <p>Sign in again. Drafts can be restored only for the same account.</p> : state === 'inactive' && <p>Contact an account administrator to restore access.</p>}
      {state === 'failed' && <Notice tone="danger" title="Sign-in failed.">Check your username and password, then try again.</Notice>}
      {notice}
      {demoLogins.length > 0 && state !== 'inactive' && <section className="demo-login" aria-label="Demo accounts">
        <label className="field"><span>Demo account</span><select aria-label="Demo account" value={demoUsername} disabled={busy} onChange={event => chooseDemo(event.target.value)}><option value="">Use another account</option>{demoLogins.map(account => <option key={account.username} value={account.username}>{account.label}</option>)}</select></label>
        <p>Shared demo accounts · fictional data only.</p>
        {demoUsername && !password && <button className="button" type="button" disabled={busy} onClick={() => chooseDemo(demoUsername)}>Fill demo details again</button>}
      </section>}
      {state === 'inactive' ? <div className="login-actions"><small>Reference: DEMO-ACCOUNT-INACTIVE</small><Button kind="primary" onClick={onReturn}>Return to sign in</Button></div>
        : <form onSubmit={e => { e.preventDefault(); if (ready && !busy) onSignIn(username.trim(), password) }}><label className="field"><span>Username</span><input className="line-input" value={username} onChange={e => { loginEdited.current = true; setDemoUsername(''); setUsername(e.target.value) }} aria-label="Username" placeholder="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus /></label><label className="field"><span>Password</span><span className="password-field"><input className="line-input" type={showPassword ? 'text' : 'password'} value={password} onChange={e => { loginEdited.current = true; setDemoUsername(''); setPassword(e.target.value) }} aria-label="Password" placeholder="Password" autoComplete="current-password" /><button className="password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword(value => !value)}>{showPassword ? 'Hide' : 'Show'}</button></span></label><div className="login-actions"><Button kind="primary" type="submit" disabled={!ready || busy}>{busy ? 'Signing in…' : 'Sign in'}</Button></div></form>}
    </main>
  </div>
}

// The real sign-in flow (S01): checks the existing session first, then signs in against the server.
function SignIn() {
  const auth = useAuth()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<SignInFailure | null>(null)
  const [failures, setFailures] = useState(0)
  if (auth.status === 'checking') return <div className={`login-screen ${DESIGN_REVIEW ? '' : 'live-ui'}`}><main className="login-card" aria-busy="true"><div className="login-brand"><ProductIdentity /></div><div className="state-panel"><span className="spinner" /><h3>Checking your session</h3></div></main></div>
  const signIn = async (username: string, password: string) => {
    setBusy(true)
    const result = await auth.signIn(username, password)
    setBusy(false)
    if (result) { setFailure(result); setFailures(n => n + 1) } else setFailure(null)
  }
  const unavailable = failure === 'unavailable' || (failure === null && auth.serviceDown)
  const notice = unavailable ? <Notice tone="warning" title="The service is unavailable." actions={failure === null ? <Button onClick={auth.retryCheck}>Try again</Button> : undefined}>Check your connection, then try again. Nothing was signed in.</Notice>
    : failure === 'blocked' ? <Notice tone="danger" title="Sign-in is blocked.">The request was not allowed from this address. Open the app from the address your administrator gave you.</Notice>
    : failure === 'other' ? <Notice tone="danger" title="Sign-in could not be completed.">Try again. If it keeps failing, contact an administrator.</Notice>
    : auth.notice === 'signed-out' && failure === null ? <Notice tone="success" title="You have signed out.">Sign in again to continue.</Notice>
    : null
  const state: SessionState = failure === 'invalid' ? 'failed' : auth.notice === 'expired' ? 'expired' : 'login'
  return <SessionScreen state={state} busy={busy} notice={notice} failures={failures} onSignIn={(u, p) => void signIn(u, p)} onReturn={() => setFailure(null)} />
}

// Account menu in the suite header: who is signed in, and Sign out (S01 AC5).
function UserMenu({ persona }: { persona: string }) {
  const auth = useOptionalAuth()
  const me = useMe()
  const [open, setOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const [failed, setFailed] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); ref.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus() } }
    ref.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus()
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  const signOut = async () => {
    if (!auth || signingOut) return
    setSigningOut(true)
    setFailed(!(await auth.signOut()))
    setSigningOut(false)
  }
  return <div className="user-menu-wrap" ref={ref} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }}>
    <button className="suite-icon me" title={`${me} · ${persona}`} aria-label={`Account: ${me}, ${persona}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}><Avatar name={me} size={32} /></button>
    {open && <div className="user-menu" role="menu">
      <div className="user-menu-head"><Avatar name={me} size={40} /><div><strong>{me}</strong><small>{auth?.identity ? `${auth.identity.user.username} · ` : ''}{persona}</small></div></div>
      {auth?.identity && <div className="account-access-description"><strong>Your access</strong>{accountAccess(auth.identity).descriptions.map(text => <p key={text}>{text}</p>)}{!accountAccess(auth.identity).areas.length && <p>No application access is currently assigned.</p>}</div>}
      {auth && <button className="user-menu-item" role="menuitem" onClick={() => void auth.refreshAccess()}><Icon name="refresh" size={16} />Check my access</button>}
      {auth && <button className="user-menu-item" role="menuitem" disabled={signingOut} onClick={() => void signOut()}><Icon name="signout" size={16} />{signingOut ? 'Signing out…' : 'Sign out'}</button>}
      {failed && <small className="field-error" role="alert">Couldn’t sign out. Check your connection and try again.</small>}
    </div>}
  </div>
}

/** Sign out stays visible in the navigation: client testers could not find it inside the avatar menu (13 Nov 2026). */
function SignOutLink() {
  const auth = useOptionalAuth()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!auth?.identity) return null
  const signOut = async () => {
    if (busy) return
    setBusy(true)
    setFailed(!(await auth.signOut()))
    setBusy(false)
  }
  return <><button type="button" className="rd-nav rd-signout" aria-label="Sign out" title="Sign out" disabled={busy} onClick={() => void signOut()}><Icon name="signout" size={20} /><span className="rd-lbl">{busy ? 'Signing out…' : 'Sign out'}</span></button>
    {failed && <small className="field-error" role="alert">Couldn’t sign out. Try again.</small>}</>
}

const personaFor = (target: string) => target === 'accounts' ? 'Account administrator' : target.startsWith('management') && target !== 'management-denied' ? 'Reporting-only manager' : 'Operations'

type LivePage = LiveArea

const navIcon = (page: LivePage) => page === 'Workspace' ? 'grid' : page === 'Reconciliation' ? 'compare' : page === 'Payroll' ? 'calendar' : page === 'Insights' ? 'chart' : page === 'Imports' ? 'upload' : page === 'Accounts' ? 'shield' : page === 'Settings & Policies' ? 'settings' : 'rules'
const mainAreas: LivePage[] = ['Workspace', 'Imports', 'Reconciliation', 'Payroll', 'Insights']

const NAV_TASKS: Record<LivePage, { label: string; short: string; description: string }> = {
  Workspace: { label: 'Cases & follow-ups', short: 'Cases', description: 'Find delays and next actions' },
  Reconciliation: { label: 'Reconcile payments', short: 'Reconcile', description: 'Match payments and investigate differences' },
  Imports: { label: 'Upload & compare', short: 'Upload', description: 'Review requests, payments and source files' },
  Payroll: { label: 'Payroll calendar', short: 'Payroll', description: 'View pay cycles and submission dates' },
  Insights: { label: 'Reports', short: 'Reports', description: 'Review workload and payment trends' },
  Accounts: { label: 'Accounts', short: 'Accounts', description: 'Manage people and access' },
  'EA rules': { label: 'EA rules', short: 'EA rules', description: 'Manage calculation rates' },
  'Settings & Policies': { label: 'Settings & Policies', short: 'Settings', description: 'View and configure business rules' },
}

/** App shell (8 Nov redesign): left navigation from 1100px, an icon rail from 700px, a top bar and bottom tabs below. */
export function LiveFrame({ children, section = 'Workspace', onNavigate }: {
  children: ReactNode; section?: LivePage | null; onNavigate?: (page: LivePage) => void
}) {
  const auth = useOptionalAuth()
  const me = useMe()
  const identity = auth?.identity ?? null
  const access = accountAccess(identity)
  const pages = access.areas
  const [more, setMore] = useState(false)
  const navId = useId()
  // Real navigation preserves browser Back and invokes the existing dirty-form guards.
  const target = (page: LivePage) => ({ href: areaHref(page) })
  const main = mainAreas.filter(page => pages.includes(page))
  const settings = pages.filter(page => !mainAreas.includes(page))
  // Accounts without a main work area (administration, EA rules) still get their pages as tabs.
  const tabs = (main.length ? main : pages).slice(0, 3)
  const overflow = pages.filter(page => !tabs.includes(page))
  const link = (page: LivePage, location: 'sidebar' | 'more') => {
    const item = NAV_TASKS[page], descriptionId = `${navId}-${location}-${page.replace(/\W/g, '')}`
    return <a key={page} className="rd-nav" {...target(page)} aria-label={item.label} aria-describedby={descriptionId} title={item.label} aria-current={section === page ? 'page' : undefined}><Icon name={navIcon(page)} size={20} /><span className="rd-compact-label" aria-hidden="true">{item.short}</span><span className="rd-lbl"><strong>{item.label}</strong><small id={descriptionId}>{item.description}</small></span></a>
  }
  const home = pages[0] && { ...target(pages[0]), label: `EA Tracker ${pages[0].toLowerCase()}`, title: `Go to ${pages[0].toLowerCase()}` }
  const brand = (compact: boolean) => home
    ? <a className="rd-brand" href={home.href} aria-label={home.label} title={home.title}><span className="rd-logo product-monogram" aria-hidden="true">EA</span>{!compact && <span><strong>EA Tracker</strong></span>}</a>
    : <div className="rd-brand"><span className="rd-logo product-monogram" aria-hidden="true">EA</span>{!compact && <span><strong>EA Tracker</strong></span>}</div>
  return <div className="rd-app"><div className="app-shell live-ui rd-shell">
    <a className="skip-link" href="#main-content">Skip to content</a>

    <aside className="rd-side">
      {/* Only the navigation scrolls: a scrolling box also clips sideways, which cut off the account menu. */}
      <div className="rd-side-scroll">
        {brand(false)}
        {pages.length > 0 && <nav className="rd-links" aria-label="Main">{main.map(page => link(page, 'sidebar'))}<span className="rd-grow" />{settings.map(page => link(page, 'sidebar'))}</nav>}
      </div>
      <div className="rd-me"><UserMenu persona={access.label} /><span className="rd-who"><strong>{me}</strong><small>{access.label}</small></span></div>
      <SignOutLink />
    </aside>
    <header className="rd-mtop">{brand(true)}<strong className="rd-here">{section ? NAV_TASKS[section].short : 'EA Tracker'}</strong><span className="rd-grow" /><UserMenu persona={access.label} /></header>

    <div className="live-main" id="main-content" tabIndex={-1}>{auth?.accessNotice && <div className="access-update" role="status">{auth.accessNotice}</div>}{children}</div>
    {pages.length > 0 && <nav className="rd-tabs" aria-label="Main">
      {tabs.map(page => <a key={page} {...target(page)} aria-label={NAV_TASKS[page].label} aria-current={section === page ? 'page' : undefined}><Icon name={navIcon(page)} size={22} /><span>{NAV_TASKS[page].short}</span></a>)}
      {/* Always shown on phones: More also holds Sign out. */}
      {<button type="button" aria-haspopup="dialog" aria-expanded={more} onClick={() => setMore(value => !value)}><Icon name="more" size={22} /><span>More</span></button>}
    </nav>}
    <ResponsiveDialog open={more} title="More" onClose={() => setMore(false)}>
      <nav className="rd-more-links" aria-label="More destinations">{overflow.map(page => link(page, 'more'))}</nav>
      <div className="rd-more-links"><SignOutLink /></div>
    </ResponsiveDialog>
    <footer className="live-footer"><span>EA Tracker</span>{CLIENT_DEMO && <span className="demo-data-notice">{DEMO_DATA_NOTICE}</span>}<TimeZoneNotice /></footer>
  </div></div>
}

function AppShell({ workspaceIntro }: { workspaceIntro?: ReactNode }) {

  const auth = useOptionalAuth()
  const identity = auth?.identity ?? null
  const canOps = DESIGN_REVIEW || hasCapability(identity, 'operations')
  const canAdmin = !DESIGN_REVIEW && hasCapability(identity, 'account_admin')
  const canRuleAdmin = !DESIGN_REVIEW && hasCapability(identity, 'ea_rule_admin')
  // Start on the page the user was on before the session ended or the tab was reloaded, if the account may
  // still open it; otherwise on the first page its capabilities allow.
  const [page, setPage] = useState<Page>(() => {
    const allowed: Page[] = DESIGN_REVIEW ? [...(canOps ? opsNav : []), ...(canAdmin ? adminNav : []), ...(canRuleAdmin ? [{ label: 'EA rules' as const }] : [])].map(n => n.label) : accountAccess(identity).areas
    const requested = !DESIGN_REVIEW ? requestedArea(window.location) : null
    if (requested) return requested
    const resumed = !DESIGN_REVIEW && identity ? loadResume(identity.user.id) : null
    return allowed.find(label => label === resumed) ?? allowed[0] ?? 'Workspace'
  })
  const [detail, setDetail] = useState(false)
  const [detailTab, setDetailTab] = useState<CaseTab>('Overview')
  const [opts, setOpts] = useState<ReviewOpts>({})
  const [nonce, setNonce] = useState(0)
  const [review, setReview] = useState<{ frame: Frame; state?: string } | null>(null)
  const [board, setBoard] = useState(false)
  const [newCase, setNewCase] = useState<NewCaseState | null>(null)
  const [reminders, setReminders] = useState(false)
  const [controls, setControls] = useState(false)
  const [reviewPersona, setPersona] = useState('Operations')
  // Signed in: the server's capabilities decide the view. Design review: the persona switch does.
  const persona = DESIGN_REVIEW ? reviewPersona : canOps ? 'Operations' : 'Account administrator'
  const [session, setSession] = useState<SessionState | null>(null)
  const title = detail ? 'Payment case' : page
  const liveTitle = page === 'Imports' ? importTaskNames[currentImportTask(window.location.search)] : isLiveArea(page) ? NAV_TASKS[page].label : page
  usePageTitle(DESIGN_REVIEW ? null : auth && auth.status !== 'authenticated' ? 'Sign in' : liveTitle)
  useEffect(() => { if (!DESIGN_REVIEW && identity && isLiveArea(page) && canOpenArea(identity, page)) saveResume(identity.user.id, page) }, [page, identity])
  const reset = () => { setControls(false); setBoard(false); setDetail(false); setNewCase(null); setReminders(false); setSession(null); setOpts({}); setNonce(n => n + 1) }
  const go = (p: Page) => { reset(); setReview(null); setPage(p) }
  // In review mode, in-screen navigation keeps the review bar on the matching catalogue frame.
  const track = (id: string) => setReview(r => r && { frame: frameById(id) })
  const openCase = (tab: CaseTab = 'Overview', o: ReviewOpts = {}) => { setPage('Workspace'); setDetailTab(tab); setOpts(o); setDetail(true); setNonce(n => n + 1) }
  const apply = (target: string) => {
    switch (target) {
      case 'session-login': case 'session-failed': case 'session-expired': case 'session-inactive': setSession(target.slice(8) as SessionState); break
      case 'workspace': setPage('Workspace'); break
      case 'workspace-loading': setPage('Workspace'); setOpts({ workspace: 'loading' }); break
      case 'workspace-error': setPage('Workspace'); setOpts({ workspace: 'error' }); break
      case 'workspace-empty': setPage('Workspace'); setOpts({ search: 'PAY-DEMO-099' }); break
      case 'reminders': setPage('Workspace'); setReminders(true); break
      case 'help': setPage('Help'); break
      case 'new-case': setPage('Workspace'); setNewCase('form'); break
      case 'new-case-error': setPage('Workspace'); setNewCase('error'); break
      case 'new-case-success': setPage('Workspace'); setNewCase('success'); break
      case 'case': openCase(); break
      case 'conflict': openCase('Overview', { conflict: true }); break
      case 'transfer': openCase('Overview', { transfer: true }); break
      case 'history': openCase('History'); break
      case 'comments': openCase('Comments'); break
      case 'calculation': openCase('Calculation'); break
      case 'calculation-missing': openCase('Calculation', { missing: true }); break
      case 'documents': openCase('Documents'); break
      case 'documents-failure': openCase('Documents', { documentMode: 'failure' }); break
      case 'documents-unavailable': openCase('Documents', { documentMode: 'unavailable' }); break
      case 'imports': setPage('Imports'); break
      case 'imports-validate': setPage('Imports'); setOpts({ importStep: 3 }); break
      case 'imports-actual': setPage('Imports'); setOpts({ importMode: 'Actual', importStep: 2 }); break
      case 'imports-result': setPage('Imports'); setOpts({ importStep: 5 }); break
      case 'reconciliation': setPage('Reconciliation'); break
      case 'reconciliation-ready': setPage('Reconciliation'); setOpts({ reconReady: true }); break
      case 'rules': setPage('Rules'); break
      case 'rules-create': setPage('Rules'); setOpts({ ruleCreate: true }); break
      case 'accounts': setPage('Accounts'); break
      case 'metrics': setPage('Operations metrics'); break
      default: if (target.startsWith('management')) { setPage('Management summary'); setOpts({ management: (target.split('-')[1] ?? 'ready') as ManagementState }) }
    }
  }
  const openFrame = (frame: Frame, target: string, state?: string) => { reset(); setReview({ frame, state }); setPersona(personaFor(target)); apply(target) }
  const open = (target: string) => {
    const frame = frames.find(f => f.target === target || f.states.some(s => s.target === target))
    if (frame) openFrame(frame, target, frame.states.find(s => s.target === target)?.label)
  }
  const step = (delta: number) => { const f = review && frames[frames.indexOf(review.frame) + delta]; if (f) openFrame(f, f.target) }
  const toBoard = () => { reset(); setReview(null); setBoard(true) }
  const bar = review && <ReviewBar frame={review.frame} state={review.state} onStep={step} onStoryboard={toBoard} />
  const navItems = persona === 'Account administrator' ? adminNav : persona === 'Reporting-only manager' ? managerNav : opsNav

  if (!DESIGN_REVIEW && auth && auth.status !== 'authenticated') return <SignIn />
  if (!DESIGN_REVIEW && !accountAccess(identity).areas.length) return <LiveFrame section={null}><AccessDenied /></LiveFrame>
  if (!DESIGN_REVIEW && isLiveArea(page) && !canOpenArea(identity, page)) return <LiveFrame section={null} onNavigate={go}><AccessDenied area={page} /></LiveFrame>
  // The signed-in application has an explicit live page list. Legacy prototype state
  // (including storyboard, mock details and session examples) can only render below this return.
  if (!DESIGN_REVIEW) return <LiveFrame section={isLiveArea(page) ? page : 'Workspace'} onNavigate={go}>
    <main aria-label={isLiveArea(page) ? page : 'Workspace'}>
      {page === 'Settings & Policies' ? <PolicyDashboard key={nonce} /> : page === 'Accounts' ? <Accounts key={nonce} /> : page === 'Payroll' ? <PayrollPage key={nonce} /> : page === 'Insights' ? <InsightsPage key={nonce} /> : page === 'Imports' ? <ImportsPage key={nonce} /> : page === 'Reconciliation' ? <BatchReconciliation key={nonce} /> : page === 'EA rules' ? <EARuleManagementPage key={nonce} /> : <WorkspacePage key={nonce} onNew={() => setNewCase('form')} intro={workspaceIntro} />}
    </main>
    {newCase && <NewCase key={nonce} initialState={newCase}
      onClose={() => { setNewCase(null); setNonce(n => n + 1) }}
      onCreated={record => { setNewCase(null); if (record.id !== undefined) navigateToCase(record.id) }} />}
  </LiveFrame>
  if (session) return <SessionScreen key={nonce} state={session} bar={bar} onSignIn={() => { if (review) openFrame(frameById('M02'), 'workspace'); else setSession(null) }} onReturn={() => { setSession('login'); setReview(r => r && { frame: r.frame }) }} />
  const openFromWorkspace = () => { openCase(); track('M04') }
  const content = board ? <Storyboard onOpen={openFrame} />
    : detail ? <CaseDetail key={nonce} onBack={() => { setDetail(false); track('M02') }} initialTab={detailTab} opts={opts} onTab={t => track(t === 'Calculation' ? 'M05' : t === 'Documents' ? 'M06' : 'M04')} />
    : page === 'Workspace' ? <Workspace key={nonce} onOpen={openFromWorkspace} onNew={() => { setNewCase('form'); track('M03') }} onReminders={() => setReminders(true)} variant={opts.workspace ?? 'ready'} onRetry={() => setOpts({})} initialSearch={opts.search} />
    : page === 'Imports' ? <PreviewOnly><Imports key={nonce} initialMode={opts.importMode} initialStep={opts.importStep} /></PreviewOnly>
    : page === 'Reconciliation' ? <PreviewOnly><Reconciliation key={nonce} initialReady={opts.reconReady} /></PreviewOnly>
    : page === 'Rules' ? <PreviewOnly><Rules key={nonce} initialCreating={opts.ruleCreate} /></PreviewOnly>
    : page === 'Operations metrics' ? <Metrics key={nonce} />
    : page === 'Help' ? <Help />
    : page === 'Accounts' ? <Accounts key={nonce} />
    : <ManagementSummary state={opts.management ?? 'ready'} />
  return <div className="app-shell">
    <SuiteHeader>
      {DESIGN_REVIEW && <div className="global-search"><Icon name="search" size={16} /><input placeholder="Search cases and help" aria-label="Search cases and help" /></div>}
      <div className="suite-actions">{DESIGN_REVIEW && <><button className="suite-icon" onClick={() => setReminders(true)} aria-label="Reminders" title="Reminders"><Icon name="bell" size={20} /><span className="suite-badge">3</span></button><button className="suite-icon" onClick={() => go('Help')} aria-label="Help" title="Help"><Icon name="help" size={20} /></button></>}<UserMenu persona={persona} /></div>
    </SuiteHeader>
    <div className="shell-body"><aside className="app-bar">
      <nav aria-label="Main">{navItems.map(n => { const active = !board && (page === n.label && !detail || n.label === 'Workspace' && detail); return <button key={n.label} className={active ? 'active' : ''} aria-current={active ? 'page' : undefined} title={n.label} onClick={() => go(n.label)}><span className="app-icon"><Icon name={n.icon} size={22} /></span><span>{n.short}</span>{DESIGN_REVIEW && n.label === 'Workspace' && <b className="app-badge">5</b>}</button> })}</nav>
      {DESIGN_REVIEW && <div className="app-bar-bottom"><button className={board ? 'active' : ''} aria-current={board ? 'page' : undefined} onClick={toBoard} title="Storyboard (design review)"><span className="app-icon"><Icon name="flow" size={22} /></span><span>Storyboard</span></button><button onClick={() => setControls(true)} title="Prototype controls"><span className="app-icon"><Icon name="settings" size={22} /></span><span>Controls</span></button></div>}</aside>
      <main className="canvas" aria-label={board ? 'Storyboard' : title}>
        <div className="site-header"><span className="site-tile">EA</span><div className="site-name"><strong>Operations</strong><span>{board ? 'Design review · prototype storyboard' : persona === 'Operations' ? 'Above EA payment cases · shared Operations site' : persona === 'Account administrator' ? 'Account administration' : 'Reporting-only access'}</span></div>{DESIGN_REVIEW && <div className="facepile" title="Site members">{['Mia Chen', 'Sam Lee', 'Jordan Kim'].map(n => <Avatar key={n} name={n} size={28} />)}<span className="facepile-more">+2</span></div>}</div>
        {bar}{content}
      </main>
    </div>
    {newCase && <NewCase key={nonce} initialState={newCase} onClose={() => { setNewCase(null); setNonce(n => n + 1); track('M02') }} onCreated={record => { setNewCase(null); if (record.id !== undefined) { navigateToCase(record.id); return } openCase('Overview', { createdCase: record }); track('M04') }} />}
    {reminders && <div className="panel-layer" onMouseDown={e => e.target === e.currentTarget && setReminders(false)}><aside className="panel narrow"><div className="panel-header"><div><span className="eyebrow">In-app reminders</span><h2>Reminders</h2></div><button className="icon-button" onClick={() => setReminders(false)} aria-label="Close reminders"><Icon name="close" /></button></div><div className="panel-body">{[['PAY-DEMO-014', 'Calculation review due', 'Due basis: target review date · Today'], ['PAY-DEMO-013', 'Evidence follow-up', 'Due basis: 3 days in Evidence needed'], ['PAY-DEMO-010', 'Policy clarification', 'Due basis: blocker review date · Tomorrow']].map((r, i) => <button className="reminder" key={r[0]} onClick={() => { setReminders(false); if (i === 0) openFromWorkspace() }}><span className="reminder-icon"><Icon name="clock" /></span><span><b className="mono">{r[0]}</b><strong>{r[1]}</strong><small>{r[2]}</small></span><Icon name="chevron" size={16} /></button>)}</div></aside></div>}
    {controls && <PrototypeControls onClose={() => setControls(false)} persona={persona} setPersona={setPersona} go={go} open={open} onStoryboard={toBoard} onSession={s => { reset(); setReview(null); setSession(s) }} />}
  </div>
}

export default function PrototypeApp({ workspaceIntro }: { workspaceIntro?: ReactNode } = {}) {
  const auth = useOptionalAuth()
  // A different user, or a sign-out, must never inherit the previous user's open case, panels or filters:
  // remounting on the user ID drops all of the shell's state.
  return <AppShell key={`${auth?.identity?.user.id ?? 'anonymous'}:${capabilityKey(auth?.identity ?? null)}`} workspaceIntro={workspaceIntro} />
}
