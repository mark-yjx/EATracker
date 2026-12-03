import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { hasCapability } from '../api/auth.ts'
import { formatTimestamp } from '../dateTime.ts'
import { policyServices, type Catalog, type Kind, type PolicyServices, type Revision } from './api.ts'
import { policyNames, valueLines } from './PolicyValues.tsx'
import PolicyEditor from './PolicyEditor.tsx'
import PolicyDetails from './PolicyDetails.tsx'
import { policyDescriptions, policyHighlight, policyIcons, policyStatus } from './policyPresentation.ts'
import Icon from '../ui/Icon.tsx'
import SectionTabs from '../ui/SectionTabs.tsx'
import FilterSelect from '../ui/FilterSelect.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import './policies.css'

const kinds: Kind[] = ['review', 'late_payment', 'ps_code']
export default function PolicyDashboard({ services = policyServices, admin, scope }: { services?: PolicyServices; admin?: boolean; scope?: string }) {
  const identity = useOptionalAuth()?.identity
  const isAdmin = admin ?? hasCapability(identity ?? null, 'account_admin')
  const actorScope = scope ?? `${identity?.user.id}:${identity?.operations_team_id ?? 'admin'}`
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [tab, setTab] = useState('rules')
  const [selected, setSelected] = useState<Kind | null>(null)
  const [visited, setVisited] = useState<Kind[]>([])
  const [draftKinds, setDraftKinds] = useState<Kind[]>([])
  const [details, setDetails] = useState<Revision | null>(null)
  const tabsId = useId()
  const [historyKind, setHistoryKind] = useState<Kind>('review')
  const [history, setHistory] = useState<Revision[]>([])
  const [offset, setOffset] = useState(0)
  const [more, setMore] = useState(false)
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historyAttempt, setHistoryAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [historyStatus, setHistoryStatus] = useState('all')
  const loadEpoch = useRef(0)
  const reload = useCallback(async () => {
    const epoch = ++loadEpoch.current
    setLoading(true); setError(''); setOffset(0)
    try { const value = await services.catalog(); if (epoch === loadEpoch.current) { setCatalog(value); setRevision(value => value + 1) } }
    catch (cause) { if (epoch === loadEpoch.current) setError(cause instanceof Error ? cause.message : 'Policies could not be loaded.') }
    finally { if (epoch === loadEpoch.current) setLoading(false) }
  }, [services])
  useEffect(() => { setCatalog(null); setVisited([]); setDraftKinds([]); setSelected(null); setDetails(null); setHistory([]); void reload(); return () => { loadEpoch.current++ } }, [reload, actorScope])
  useEffect(() => {
    const times = catalog?.scheduled.map(row => Date.parse(row.effective_at ?? '')).filter(Number.isFinite) ?? []
    if (!times.length) return
    const wait = Math.min(...times) - Date.now() + 100
    const timer = window.setTimeout(() => void reload(), Math.min(2_147_483_647, wait > 0 ? wait : 60_000))
    return () => clearTimeout(timer)
  }, [catalog, reload])
  useEffect(() => {
    if (tab !== 'history') return
    const controller = new AbortController(); setHistoryBusy(true); setHistoryError('')
    services.history(historyKind, offset, controller.signal).then(rows => { if (!controller.signal.aborted) { setHistory(previous => { const next = offset ? [...previous.slice(0, offset), ...rows] : rows; return Array.from(new Map(next.map(row => [`${row.kind}:${row.version}`, row] as const)).values()) }); setMore(rows.length === 100) } }).catch(cause => { if (!controller.signal.aborted) setHistoryError(cause instanceof Error ? cause.message : 'History could not be loaded.') }).finally(() => { if (!controller.signal.aborted) setHistoryBusy(false) })
    return () => controller.abort()
  }, [services, historyKind, offset, revision, tab, historyAttempt])
  const canEdit = isAdmin && !!catalog?.permissions.can_edit && !error
  const hasPending = (kind: Kind) => { try { return !!localStorage.getItem(`donut.policy-publication.v1:${actorScope}:${kind}`) } catch { return false } }
  const recordDraft = useCallback((kind: Kind, dirty: boolean) => setDraftKinds(previous => dirty ? previous.includes(kind) ? previous : [...previous, kind] : previous.includes(kind) ? previous.filter(item => item !== kind) : previous), [])
  function editPolicy(kind: Kind) {
    setSelected(kind); setVisited(previous => previous.includes(kind) ? previous : [...previous, kind])
  }
  function showHistory(kind: Kind) {
    if (kind !== historyKind) { setHistory([]); setOffset(0) }
    setHistoryKind(kind); setQuery(''); setHistoryStatus('all'); setTab('history')
    requestAnimationFrame(() => document.getElementById(`${tabsId}-tab-history`)?.focus())
  }
  const visibleHistory = history.filter(item => (historyStatus === 'all' || item.status === historyStatus) && `${item.version} ${item.status} ${item.created_at ?? ''} ${item.effective_at ?? ''} ${item.reason ?? ''} ${item.changed_by_user_id ?? ''} ${valueLines(item.values).flat().join(' ')}`.toLowerCase().includes(query.trim().toLowerCase()))
  return <div className="page policies-page">
    <header className="policies-heading"><div><span className="policies-eyebrow">OPERATIONS</span><div className="policies-title"><h1>Settings &amp; Policies</h1><HelpPopover title="About settings and policies"><p>Shared rules for payment reviews, delayed-payment follow-ups and PS codes. Authorised administrators check the impact of a change before confirming it.</p><p>Current rules stay in effect until a scheduled version begins.</p></HelpPopover></div><p>Shared rules, upcoming changes and their history.</p></div><button className="button policies-refresh" aria-label="Refresh policies" disabled={loading} onClick={() => void reload()}><span className={loading ? 'policies-refreshing' : ''}><Icon name="refresh" size={17} /></span><span>{loading ? 'Refreshing…' : 'Refresh'}</span></button></header>
    {error && <div className="policy-alert" role="alert"><span aria-hidden="true">⚠️</span><div><strong>Current rules could not be verified</strong><p>{error} {catalog && 'Earlier data and entered drafts are retained.'} Refresh before making another change.</p></div></div>}
    {catalog && <div className="policy-overview-strip"><span><i className="policy-count-dot" /><strong>{catalog.policies.filter(item => item.status === 'effective').length}</strong> in effect</span><span><Icon name="clock" size={15} /><strong>{catalog.scheduled.length}</strong> scheduled</span><span className="policy-access"><Icon name={isAdmin && catalog.permissions.can_edit ? 'shield' : 'lock'} size={15} />{isAdmin && catalog.permissions.can_edit ? 'Policy administrator' : 'Read-only'}<HelpPopover title="Policy access"><p>{isAdmin && catalog.permissions.can_edit ? 'You can draft a rule change, review its impact and confirm it.' : 'You can view current rules and their history. Authorised account administrators manage policy changes.'}</p></HelpPopover></span></div>}
    <div className="policy-nav-track" data-section={tab}><SectionTabs id={tabsId} label="Policy sections" value={tab} onChange={setTab} className="policy-section-tabs" items={[
      { value: 'rules', label: <><Icon name="rules" size={16} />Current rules</> },
      { value: 'history', label: <><Icon name="history" size={16} />Change history</> },
      { value: 'bulletins', label: <><Icon name="shield" size={16} />Verification</> },
    ]} /></div>
    <section hidden={tab !== 'rules'} role="tabpanel" id={`${tabsId}-panel-rules`} aria-labelledby={`${tabsId}-tab-rules`} tabIndex={0} className="policy-rules-panel">
      {loading && !catalog && <div className="policy-grid policy-loading" role="status"><span className="sr-only">Loading current policies…</span>{kinds.map(kind => <i key={kind} aria-hidden="true" />)}</div>}
      <div className="policy-grid">{catalog?.policies.map((item, index) => {
        const highlight = policyHighlight(item), scheduled = catalog.scheduled.filter(row => row.kind === item.kind), recovering = hasPending(item.kind)
        return <article key={item.kind} className="policy-rule-card" aria-label={policyNames[item.kind]} style={{ '--policy-delay': `${index * 55}ms` } as CSSProperties}>
          <header><span className="policy-rule-icon"><Icon name={policyIcons[item.kind]} size={21} /></span><span className={`policy-status is-${item.status}`}>{policyStatus[item.status]}</span></header>
          <h2>{policyNames[item.kind]}</h2><p className="policy-description">{policyDescriptions[item.kind]}</p>
          <div className={`policy-highlight${item.status === 'unconfigured' ? ' is-unconfigured' : ''}`}><strong>{highlight.value}</strong><span>{highlight.context}</span></div>
          <dl className="policy-card-meta"><div><dt>Version</dt><dd>{item.version}</dd></div><div><dt>Effective</dt><dd>{item.effective_at ? formatTimestamp(item.effective_at) : 'Not supplied'}</dd></div></dl>
          {scheduled.map(row => <button type="button" className="policy-scheduled-button" key={row.version} onClick={() => setDetails(row)}><Icon name="clock" size={17} /><span><strong>Scheduled · v{row.version}</strong><small>{row.effective_at ? formatTimestamp(row.effective_at) : 'Effective time not supplied'}</small></span><Icon name="chevron" size={16} /></button>)}
          <footer><button type="button" className="policy-detail-button" onClick={() => setDetails(item)} aria-label={`View ${policyNames[item.kind]}`}>View rule<Icon name="arrow" size={15} /></button><div><button type="button" className="button icon-only" onClick={() => showHistory(item.kind)} aria-label={`History: ${policyNames[item.kind]}`} title="View rule history"><Icon name="history" size={17} /></button>{canEdit && <button type="button" className="button" disabled={loading || scheduled.length > 0 && !recovering} onClick={() => editPolicy(item.kind)} aria-label={`${recovering ? 'Recover' : 'Change'} ${policyNames[item.kind]}`} title={scheduled.length && !recovering ? 'A scheduled version is waiting to take effect' : undefined}>{recovering ? 'Recover' : draftKinds.includes(item.kind) ? 'Resume draft' : 'Change'}<Icon name={recovering ? 'refresh' : 'settings'} size={15} /></button>}</div></footer>
        </article>
      })}</div>
    </section>
    <section hidden={tab !== 'history'} role="tabpanel" id={`${tabsId}-panel-history`} aria-labelledby={`${tabsId}-tab-history`} tabIndex={0} aria-label="Policy change history" className="policy-panel">
      <header className="policy-panel-heading"><div><h2>Change history</h2><p>Recorded versions and when they take effect.</p></div><span>{history.length} loaded</span></header>
      <div className="policy-history-filters"><FilterSelect label="Policy history" caption="Policy" value={historyKind} onChange={value => { setHistoryKind(value as Kind); setOffset(0); setHistory([]) }} options={kinds.map(kind => ({ value: kind, label: policyNames[kind] }))} /><FilterSelect label="Version status" caption="Status" value={historyStatus} onChange={setHistoryStatus} options={[{ value: 'all', label: 'All statuses' }, ...Object.entries(policyStatus).map(([value, label]) => ({ value, label }))]} /><label className="policy-search"><Icon name="search" size={17} /><span className="sr-only">Search loaded history</span><input type="search" placeholder="Search loaded history…" value={query} onChange={e => setQuery(e.target.value)} /></label></div>
      {historyBusy && <div className="policy-history-loading" role="status"><span className="mini-spinner" />Loading history…</div>}{historyError && <div className="policy-alert" role="alert"><span aria-hidden="true">⚠️</span><p>{historyError}</p><button className="button" disabled={historyBusy} onClick={() => setHistoryAttempt(value => value + 1)}>Retry history</button></div>}
      {!historyBusy && !historyError && !visibleHistory.length && <div className="policy-empty"><Icon name="history" size={27} /><h3>{query || historyStatus !== 'all' ? 'No matching versions' : 'No history recorded'}</h3><p>{query || historyStatus !== 'all' ? 'Try another search or status in the loaded history.' : 'Saved changes for this policy will appear here.'}</p>{(query || historyStatus !== 'all') && <button type="button" className="button" onClick={() => { setQuery(''); setHistoryStatus('all') }}>Clear filters</button>}</div>}
      {!!visibleHistory.length && <div className="policy-history-table" key={historyKind} aria-busy={historyBusy}><table><caption className="sr-only">{policyNames[historyKind]} version history</caption><thead><tr><th scope="col">Version</th><th scope="col">Rule setting</th><th scope="col">Effective</th><th scope="col">Recorded</th><th scope="col">Details</th></tr></thead><tbody>{visibleHistory.map((item, index) => <tr key={`${item.kind}:${item.version}`} style={{ '--policy-delay': `${Math.min(index, 6) * 35}ms` } as CSSProperties}>
        <th scope="row"><strong>Version {item.version}</strong><span className={`policy-status is-${item.status}`}>{policyStatus[item.status]}</span></th><td data-label="Rule setting"><strong>{policyHighlight(item).value}</strong><small>{policyHighlight(item).context}</small></td><td data-label="Effective">{item.effective_at ? formatTimestamp(item.effective_at) : 'Not supplied'}</td><td data-label="Recorded">{item.created_at ? formatTimestamp(item.created_at) : 'Not supplied'}</td><td className="policy-history-action"><button type="button" className="button" aria-label={`View policy version ${item.version}`} onClick={() => setDetails(item)}>View<Icon name="arrow" size={15} /></button></td>
      </tr>)}</tbody></table></div>}
      <footer className="policy-history-footer"><span>{visibleHistory.length} shown · {history.length} loaded{more ? ' · Older versions available' : ''}</span>{more && <button className="button" disabled={historyBusy || !!historyError} onClick={() => setOffset(value => value + 100)}>Load older history<Icon name="history" size={15} /></button>}</footer>
    </section>
    <section hidden={tab !== 'bulletins'} role="tabpanel" id={`${tabsId}-panel-bulletins`} aria-labelledby={`${tabsId}-tab-bulletins`} tabIndex={0} className="policy-panel" aria-label="Verification and internal bulletins">
      <header className="policy-panel-heading"><div><h2>Verification &amp; bulletins</h2><p>Connection status for external records.</p></div><HelpPopover title="What a policy record confirms"><p>A recorded or effective policy version is not proof of independent retention, personal signature verification or bulletin publication.</p><p>No bulletin contents, successful verification, retention period or publication schedule are inferred.</p></HelpPopover></header>
      <div className="policy-connection-grid"><article><span className="policy-rule-icon"><Icon name="shield" size={23} /></span><div><span className="policy-status is-unconfigured">Not connected</span><h3>External retention verification</h3><p>No verified retention source is available.</p></div></article><article><span className="policy-rule-icon"><Icon name="file" size={23} /></span><div><span className="policy-status is-unconfigured">Not connected</span><h3>Weekly bulletins</h3><p>No verified bulletin publication source is available.</p></div></article></div>
    </section>
    {details && <PolicyDetails revision={details} onClose={() => setDetails(null)} />}
    {isAdmin && catalog?.permissions.can_edit && kinds.filter(kind => visited.includes(kind)).map(kind => { const current = catalog.policies.find(item => item.kind === kind); return current && <PolicyEditor key={`${actorScope}:${kind}`} open={selected === kind} current={current} latestVersion={catalog.latest_versions[kind]} catalogRevision={revision} scope={actorScope} services={services} locked={loading || !!error || catalog.scheduled.some(row => row.kind === kind)} onPublished={() => { setOffset(0); void reload() }} onReload={reload} onDraftState={recordDraft} onClose={keepDraft => { setSelected(null); if (!keepDraft) setVisited(previous => previous.filter(item => item !== kind)) }} /> })}
  </div>
}
