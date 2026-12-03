import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { listAccounts, setAccountStatus, type Account, type StatusChange } from '../api/accounts.ts'
import { ApiError, NetworkError, formFieldErrors } from '../api/http.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import AccessDenied from '../auth/AccessDenied.tsx'
import Icon, { type IconName } from '../ui/Icon.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import FilterSelect from '../ui/FilterSelect.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import NoteField from '../ui/NoteField.tsx'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import AccountDetails from './AccountDetails.tsx'
import { AccountAccess, AccountAvatar, AccountFeedback, AccountStatus, accessLabel, accessOf, type AccountBanner } from './accountPresentation.tsx'
import './accounts.css'

const DESIGN_REVIEW = import.meta.env.VITE_DESIGN_REVIEW === '1'
const PAGE_SIZE = 25
let demoAccounts: Account[] = [
  { id: 'demo-admin-a', username: 'admin-a', display_name: 'Alex Admin', active: true, version: 1, operations_team_id: null, capabilities: ['account_admin'] },
  { id: 'demo-ops-b', username: 'ops-b', display_name: 'A. Patel', active: false, version: 3, operations_team_id: 'demo-team', capabilities: ['operations'] },
]

async function readDirectory(signal: AbortSignal) {
  if (DESIGN_REVIEW) return demoAccounts.map(account => ({ ...account }))
  const directory = new Map<string, Account>()
  // Counts and last-administrator protection must include more than the first API page.
  for (let offset = 0; !signal.aborted; offset += 200) {
    const page = await listAccounts(200, offset, signal)
    page.forEach(account => directory.set(account.id, account))
    if (page.length < 200) break
  }
  return [...directory.values()]
}

async function changeStatus(id: string, change: StatusChange) {
  if (!DESIGN_REVIEW) return setAccountStatus(id, change)
  const account = demoAccounts.find(item => item.id === id)!
  const updated = { ...account, active: change.active, version: account.version + 1 }
  demoAccounts = demoAccounts.map(item => item.id === id ? updated : item)
  return updated
}

function statusProblem(error: unknown): { banner: AccountBanner; reload: boolean; reasonError?: string } {
  const uncertain = { tone: 'warning' as const, title: 'The result could not be confirmed', text: 'Review the refreshed account status before trying again. Your reason is kept.' }
  if (error instanceof NetworkError) return { banner: uncertain, reload: true }
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'VERSION_CONFLICT': return { banner: { tone: 'warning', title: 'This account changed', text: 'Review its current status, then confirm again. Your reason is kept.' }, reload: true }
      case 'ACCOUNT_STATE_UNCHANGED': return { banner: { tone: 'info', title: 'Already in the requested state', text: 'No additional status change was recorded.' }, reload: true }
      case 'LAST_ACTIVE_ADMIN': return { banner: { tone: 'danger', title: 'Keep one active administrator', text: 'Re-enable another account administrator before deactivating this account.' }, reload: true }
      case 'NOT_FOUND': return { banner: { tone: 'warning', title: 'Account no longer available', text: 'Refresh the directory to review the remaining accounts.' }, reload: true }
      case 'VALIDATION_ERROR': return { banner: { tone: 'danger', title: 'Check the reason', text: 'Enter a reason of up to 2,000 characters, including formatting.' }, reload: false, reasonError: formFieldErrors(error).reason ?? 'Enter a reason for this change.' }
      case 'CSRF_FAILED': case 'ORIGIN_DENIED': return { banner: { tone: 'danger', title: 'The request was not accepted', text: 'Sign out and sign in again before retrying.' }, reload: false }
      case 'SERVICE_UNAVAILABLE': return { banner: uncertain, reload: true }
    }
    if (error.status >= 500) return { banner: uncertain, reload: true }
    return { banner: { tone: 'danger', title: 'The change could not be made', text: error.requestId ? `Try again. If it keeps failing, quote reference ${error.requestId}.` : 'Try again.' }, reload: false }
  }
  return { banner: uncertain, reload: true }
}

type StatusIntent = { account: Account; nextActive: boolean }

export default function AccountsPage() {
  const auth = useOptionalAuth()
  const selfId = auth?.identity?.user.id
  const [accounts, setAccounts] = useState<Account[]>([])
  const [load, setLoad] = useState<'loading' | 'ready' | 'error' | 'denied'>('loading')
  const [hasLoaded, setHasLoaded] = useState(false)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [access, setAccess] = useState('all')
  const [sort, setSort] = useState('username')
  const [page, setPage] = useState(0)
  const [detailsId, setDetailsId] = useState<string | null>(null)
  const [intent, setIntent] = useState<StatusIntent | null>(null)
  const [reason, setReason] = useState('')
  const [reasonError, setReasonError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [banner, setBanner] = useState<AccountBanner | null>(null)
  const [changeBanner, setChangeBanner] = useState<AccountBanner | null>(null)
  const request = useRef<AbortController | null>(null)
  const mounted = useRef(false)
  const saving = useRef(false)
  const returnFocus = useRef<HTMLElement | null>(null)
  const refreshButton = useRef<HTMLButtonElement>(null)
  useUnsavedChanges(!!intent && (!!reason.trim() || busy))

  const reload = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoad('loading')
    try {
      const next = await readDirectory(controller.signal)
      if (controller.signal.aborted || !mounted.current) return
      setAccounts(next); setHasLoaded(true); setLoad('ready')
    } catch (error) {
      if (controller.signal.aborted || !mounted.current) return
      if (error instanceof ApiError && error.status === 401) return
      if (error instanceof ApiError && error.status === 403 && error.code === 'FORBIDDEN') {
        setAccounts([]); setDetailsId(null); setIntent(null); setLoad('denied')
      } else setLoad('error')
    }
  }, [])
  useEffect(() => {
    mounted.current = true
    void reload()
    return () => { mounted.current = false; request.current?.abort() }
  }, [reload])
  useEffect(() => { setPage(0) }, [search, status, access, sort])

  const activeAccounts = accounts.filter(account => account.active)
  const activeAdmins = activeAccounts.filter(account => account.capabilities.includes('account_admin'))
  const isLastAdmin = (account: Account) => account.active && account.capabilities.includes('account_admin') && activeAdmins.length === 1
  const filtered = useMemo(() => {
    const query = search.trim().toLocaleLowerCase()
    const rows = accounts.filter(account =>
      `${account.display_name} ${account.username} ${accessOf(account)}`.toLocaleLowerCase().includes(query)
      && (status === 'all' || account.active === (status === 'active'))
      && (access === 'all' || (access === 'none' ? !account.capabilities.length : account.capabilities.includes(access))))
    return rows.sort((a, b) => {
      const order = sort === 'name' ? a.display_name.localeCompare(b.display_name) : sort === 'active-first' ? Number(b.active) - Number(a.active) : 0
      return order || a.username.localeCompare(b.username) || a.id.localeCompare(b.id)
    })
  }, [accounts, search, status, access, sort])
  const lastPage = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1)
  const currentPage = Math.min(page, lastPage)
  const visible = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
  const capabilityOptions = [...new Set([...accounts.flatMap(account => account.capabilities), ...(access !== 'all' && access !== 'none' ? [access] : [])])].sort((a, b) => accessLabel(a).localeCompare(accessLabel(b)))
  const filteredBy = !!search.trim() || status !== 'all' || access !== 'all'
  const clearFilters = () => { setSearch(''); setStatus('all'); setAccess('all'); setPage(0) }
  const details = accounts.find(account => account.id === detailsId)
  const selected = accounts.find(account => account.id === intent?.account.id)
  const target = selected ?? intent?.account
  const alreadyRequested = !!intent && !!selected && selected.active === intent.nextActive
  const protectedTarget = !!selected && isLastAdmin(selected) && !intent?.nextActive
  const canConfirm = !!selected && load === 'ready' && !alreadyRequested && !protectedTarget && !busy

  function openStatus(account: Account, trigger?: HTMLElement) {
    if (load !== 'ready' || saving.current || isLastAdmin(account)) return
    if (trigger) returnFocus.current = trigger
    setDetailsId(null)
    setIntent({ account, nextActive: !account.active })
    setReason(''); setReasonError(undefined); setChangeBanner(null); setBanner(null)
  }
  function closeStatus() {
    if (saving.current) return
    setIntent(null); setChangeBanner(null); setReason(''); setReasonError(undefined)
  }
  async function confirm(event: FormEvent) {
    event.preventDefault()
    if (!canConfirm || !intent || !selected || saving.current) return
    const trimmed = reason.trim()
    if (!trimmed || trimmed.length > 2000) { setReasonError(!trimmed ? 'Add a reason for this change.' : 'Use 2,000 characters or fewer, including formatting.'); return }
    const requested = intent.nextActive
    saving.current = true; setBusy(true); setChangeBanner(null); setReasonError(undefined)
    try {
      const updated = await changeStatus(selected.id, { active: requested, expected_version: selected.version, reason: trimmed })
      if (!requested && updated.id === selfId) { auth?.sessionEnded(); return }
      if (!mounted.current) return
      setAccounts(current => current.map(account => account.id === updated.id ? updated : account))
      setIntent(null); setReason('')
      setBanner({ tone: 'success', title: `${updated.display_name} ${requested ? 're-enabled' : 'deactivated'}`, text: requested ? 'They can sign in again. The status change has been recorded.' : 'Sign-in is disabled and existing sessions are revoked. The status change has been recorded.' })
    } catch (error) {
      if (!mounted.current || error instanceof ApiError && error.status === 401) return
      if (error instanceof ApiError && error.status === 403 && error.code === 'FORBIDDEN') {
        setAccounts([]); setIntent(null); setLoad('denied'); return
      }
      const outcome = statusProblem(error)
      setChangeBanner(outcome.banner); setReasonError(outcome.reasonError)
      if (outcome.reload) await reload()
    } finally {
      saving.current = false
      if (mounted.current) setBusy(false)
    }
  }

  const metrics: { label: string; value: number; caption: string; icon: IconName; status: string; access: string }[] = [
    { label: 'All accounts', value: accounts.length, caption: 'Full directory', icon: 'person', status: 'all', access: 'all' },
    { label: 'Active', value: activeAccounts.length, caption: 'Sign-in enabled', icon: 'check', status: 'active', access: 'all' },
    { label: 'Inactive', value: accounts.length - activeAccounts.length, caption: 'Sign-in disabled', icon: 'lock', status: 'inactive', access: 'all' },
    { label: 'Active administrators', value: activeAdmins.length, caption: 'Account administration', icon: 'shield', status: 'active', access: 'account_admin' },
  ]

  if (load === 'denied') return <AccessDenied area="Accounts" />
  return <div className="page accounts-page accounts-redesign">
    <header className="accounts-heading">
      <div><p>Administration · User management</p><div><h1>Accounts</h1><HelpPopover title="About account management"><p>Review assigned access and manage whether an account can sign in. Status changes require a reason and are recorded in administration history.</p><p>At least one account administrator must stay active. Inactive users retain their historical attribution.</p></HelpPopover></div></div>
      <button ref={refreshButton} className={`button accounts-refresh${load === 'loading' ? ' is-loading' : ''}`} type="button" disabled={load === 'loading' || busy} onClick={() => void reload()}><Icon name="refresh" size={17} />{load === 'loading' ? 'Refreshing…' : 'Refresh accounts'}</button>
    </header>
    {banner && <AccountFeedback banner={banner} onDismiss={() => setBanner(null)} />}
    {load === 'error' && <div className="accounts-load-error" role="alert"><span aria-hidden="true">⚠️</span><div><strong>Couldn’t refresh accounts</strong><p>{hasLoaded ? 'Showing the last loaded directory. Refresh before changing account status.' : 'The directory is temporarily unavailable. Try loading it again.'}</p></div><button className="button" type="button" onClick={() => void reload()}><Icon name="refresh" size={16} />Retry</button></div>}
    <section className="accounts-metrics" aria-label="Account totals">
      {metrics.map((metric, index) => <button key={metric.label} type="button" className="accounts-metric" style={{ '--account-delay': `${index * 45}ms` } as CSSProperties} disabled={!hasLoaded} aria-pressed={!search.trim() && metric.status === status && metric.access === access} onClick={() => { setSearch(''); setStatus(metric.status); setAccess(metric.access); setPage(0) }}><span><Icon name={metric.icon} size={17} />{metric.label}</span><strong>{hasLoaded ? metric.value.toLocaleString() : '—'}</strong><small>{metric.caption}<Icon name="arrow" size={14} /></small></button>)}
    </section>
    <section className="accounts-directory" aria-label="Account directory">
      <div className="accounts-directory-heading"><div><h2>Account directory</h2><p>People, assigned access and sign-in status.</p></div><span role="status" aria-live="polite">{load === 'loading' ? 'Updating directory…' : hasLoaded ? `${filtered.length.toLocaleString()} ${filtered.length === 1 ? 'account' : 'accounts'}${filteredBy ? ` of ${accounts.length.toLocaleString()}` : ''}` : 'Unavailable'}</span></div>
      <div className="accounts-filters" role="search" aria-label="Filter accounts">
        <label className="accounts-query"><Icon name="search" size={18} /><span className="sr-only">Search accounts</span><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Name, username or access" /></label>
        <FilterSelect label="Account status filter" caption="Status" value={status} onChange={setStatus} options={[{ value: 'all', label: 'All statuses' }, { value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }]} />
        <FilterSelect label="Assigned access filter" caption="Access" value={access} onChange={setAccess} options={[{ value: 'all', label: 'All access' }, ...capabilityOptions.map(value => ({ value, label: accessLabel(value) })), { value: 'none', label: 'No access granted' }]} />
        <FilterSelect label="Account sort order" caption="Sort by" value={sort} onChange={setSort} options={[{ value: 'username', label: 'Username A–Z' }, { value: 'name', label: 'Name A–Z' }, { value: 'active-first', label: 'Active first' }]} />
      </div>
      {filteredBy && <div className="accounts-filter-summary"><span>Filtered directory</span><button type="button" onClick={clearFilters}><Icon name="close" size={13} />Clear filters</button></div>}
      {!hasLoaded && load === 'loading' ? <div className="accounts-skeleton" role="status"><span className="sr-only">Loading accounts</span>{Array.from({ length: 4 }, (_, index) => <div key={index} aria-hidden="true"><i /><span /><span /></div>)}</div> : !hasLoaded ? <div className="accounts-empty"><Icon name="person" size={30} /><h3>Directory unavailable</h3><p>Refresh to load account information.</p></div> : !filtered.length ? <div className="accounts-empty"><Icon name={filteredBy ? 'search' : 'person'} size={30} /><h3>{filteredBy ? 'No accounts match' : 'No accounts yet'}</h3><p>{filteredBy ? 'Try another name, status or access filter.' : 'Accounts will appear here once they are provisioned.'}</p>{filteredBy && <button type="button" className="button" onClick={clearFilters}>Clear filters</button>}</div> : <div className="accounts-directory-table" aria-busy={load === 'loading'}>
        <table><caption className="sr-only">Accounts and their assigned access, status and available actions</caption><thead><tr><th scope="col">User</th><th scope="col">Assigned access</th><th scope="col">Status</th><th scope="col">Actions</th></tr></thead>
          <tbody key={`${search}|${status}|${access}|${sort}|${currentPage}`}>
            {visible.map((account, index) => <tr key={account.id} className={!account.active ? 'is-inactive' : undefined} style={{ '--account-delay': `${Math.min(index, 5) * 25}ms` } as CSSProperties}>
              <th scope="row" data-label="User"><div className="account-directory-person"><AccountAvatar account={account} /><div><button className="account-name-link" type="button" aria-label={`View account details for ${account.display_name}`} onClick={event => { returnFocus.current = event.currentTarget; setDetailsId(account.id) }}>{account.display_name || account.username}</button>{account.id === selfId && <span className="account-self-label">You</span>}<span className="account-username">{account.username}</span></div></div></th>
              <td data-label="Assigned access"><AccountAccess account={account} /></td>
              <td data-label="Status"><div className="account-directory-state"><AccountStatus active={account.active} />{isLastAdmin(account) && <span className="account-admin-protection"><Icon name="shield" size={13} />Last active admin</span>}</div></td>
              <td data-label="Actions"><div className="account-directory-actions"><button className="button account-row-action" type="button" disabled={load !== 'ready' || busy || isLastAdmin(account)} aria-label={`${account.active ? 'Deactivate' : 'Re-enable'} ${account.display_name}`} title={isLastAdmin(account) ? 'At least one account administrator must stay active' : undefined} onClick={event => openStatus(account, event.currentTarget)}><Icon name={account.active ? 'lock' : 'check'} size={15} />{account.active ? 'Deactivate' : 'Re-enable'}</button><button type="button" className="account-open-details" aria-label={`Details for ${account.display_name}`} onClick={event => { returnFocus.current = event.currentTarget; setDetailsId(account.id) }}><Icon name="chevron" size={17} /></button></div></td>
            </tr>)}
          </tbody>
        </table>
      </div>}
      {hasLoaded && <footer className="accounts-directory-footer"><span>{filtered.length ? `${currentPage * PAGE_SIZE + 1}–${Math.min((currentPage + 1) * PAGE_SIZE, filtered.length)} of ${filtered.length.toLocaleString()}` : '0 accounts'}</span><p><Icon name="shield" size={14} />Status changes are recorded</p>{lastPage > 0 && <nav aria-label="Account pages"><button type="button" className="button" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Previous</button><span>{currentPage + 1} / {lastPage + 1}</span><button type="button" className="button" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>Next</button></nav>}</footer>}
    </section>
    {details && <AccountDetails account={details} self={details.id === selfId} protectedAdmin={isLastAdmin(details)} editable={load === 'ready' && !busy} onClose={() => setDetailsId(null)} onChangeStatus={() => openStatus(details)} returnFocus={returnFocus.current?.isConnected ? returnFocus.current : refreshButton.current} />}
    {intent && target && <ResponsiveDialog open title={intent.nextActive ? 'Re-enable account' : 'Deactivate account'} onClose={closeStatus} returnFocus={returnFocus.current?.isConnected ? returnFocus.current : refreshButton.current} footer={<div className="account-dialog-actions"><span><Icon name="shield" size={14} />Recorded in history</span><button type="button" className="button" disabled={busy} onClick={closeStatus}>{alreadyRequested ? 'Done' : 'Cancel'}</button>{!alreadyRequested && <button className={`button${intent.nextActive ? ' primary' : ' account-deactivate-button'}`} type="submit" form="account-status-change" disabled={!canConfirm || !reason.trim() || reason.length > 2000}>{busy ? <><Icon name="refresh" size={16} />Saving…</> : <><Icon name={intent.nextActive ? 'check' : 'lock'} size={16} />{intent.nextActive ? 'Confirm re-enable' : 'Confirm deactivation'}</>}</button>}</div>}>
      <form id="account-status-change" className="account-status-form" aria-busy={busy} onSubmit={event => void confirm(event)}>
        <div className="account-status-person"><AccountAvatar account={target} large /><div><h3>{target.display_name || target.username}{target.id === selfId && <span className="account-self-label">You</span>}</h3><p>{target.username}</p></div></div>
        {changeBanner && <AccountFeedback banner={changeBanner} />}
        {load === 'loading' && <p className="account-status-loading" role="status"><Icon name="refresh" size={16} />Refreshing account status…</p>}
        {load === 'error' && <div className="account-status-retry" role="alert"><p>Current status couldn’t be verified. Refresh before continuing.</p><button type="button" className="button" disabled={busy} onClick={() => void reload()}><Icon name="refresh" size={15} />Refresh status</button></div>}
        <div className="account-status-comparison"><div><small>Current status</small><AccountStatus active={target.active} /></div><Icon name="arrow" size={20} /><div className="is-requested"><small>Requested status</small><AccountStatus active={intent.nextActive} /></div></div>
        {alreadyRequested ? <p className="account-status-resolved"><Icon name="check" size={18} />The account is now in the requested state. No further change is needed.</p> : !selected && load === 'ready' ? <p className="account-status-resolved">This account is no longer in the directory. Close this window to continue.</p> : <>
          <div className={`account-status-impact${!intent.nextActive ? ' is-warning' : ''}`}><span aria-hidden="true">{intent.nextActive ? <Icon name="info" size={20} /> : '⚠️'}</span><div><strong>{protectedTarget ? 'Last active administrator' : intent.nextActive ? 'A fresh sign-in is required' : target.id === selfId ? 'You will be signed out' : 'This will revoke access'}</strong><p>{protectedTarget ? 'Re-enable another account administrator before deactivating this account.' : intent.nextActive ? 'The user can sign in again. Previously revoked sessions stay revoked.' : target.id === selfId ? 'You are deactivating your own account. Your current session will end after confirmation.' : 'Existing sessions will be revoked, and this account won’t be able to sign in. Cases this person owns stay with them until a Supervisor transfers each one.'}</p></div></div>
          <NoteField label="Reason" title="Reason for access change" value={reason} onChange={value => { setReason(value); setReasonError(undefined) }} required disabled={busy} error={reasonError} maxLength={2000} placeholder="Why are you changing this account’s access?" />
        </>}
      </form>
    </ResponsiveDialog>}
  </div>
}
