import { useState } from 'react'
import type { ReactNode } from 'react'
import Icon from '../ui/Icon.tsx'
import WorkspaceList from './WorkspaceList.tsx'
import WorkspaceHistory from './WorkspaceHistory.tsx'
import WorkspaceTabs from './WorkspaceTabs.tsx'
import PaymentSources from './PaymentSources.tsx'
import { historyMode } from './archiveView.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import { hasCapability } from '../api/auth.ts'
import { useReviewScope } from '../reconciliation/useReconciliation.ts'
import './workspace.css'

export default function WorkspacePage({ onNew, intro }: { onNew: () => void; intro?: ReactNode }) {
  const scope = useReviewScope()
  return <ScopedWorkspacePage key={scope} onNew={onNew} intro={intro} />
}

/** One list of payment cases (22 Oct redesign): attention reasons, filters and sorting in one place. */
function ScopedWorkspacePage({ onNew, intro }: { onNew: () => void; intro?: ReactNode }) {
  const supervisor = hasCapability(useOptionalAuth()?.identity ?? null, 'case_supervisor')
  const requested = historyMode(new URLSearchParams(window.location.search).get('history'))
  const mode = supervisor ? requested : null
  const sources = !mode && new URLSearchParams(window.location.search).get('queue') === 'sources'
  const [revision, setRevision] = useState(0)
  return <div className="page live-workspace">
    <header className="workspace-heading">
      <div className="workspace-title"><span className="workspace-eyebrow">Operations</span><h1>Cases &amp; follow-ups</h1></div>
      <div className="heading-actions"><button className="button icon-button" aria-label="Refresh workspace" title="Refresh workspace" onClick={() => setRevision(n => n + 1)}><Icon name="refresh" size={16} /></button><button data-new-case className="button primary" onClick={onNew}><Icon name="plus" size={18} />New case</button></div>
    </header>
    {intro}
    {mode ? <><WorkspaceTabs active={mode} /><WorkspaceHistory mode={mode} revision={revision} /></>
      : sources ? <><WorkspaceTabs active="sources" /><PaymentSources revision={revision} /></>
      : <WorkspaceList revision={revision} />}
  </div>
}
