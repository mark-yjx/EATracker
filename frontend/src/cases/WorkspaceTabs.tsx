import { hasCapability } from '../api/auth.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import type { ListShow } from '../api/workspaceList.ts'
import Icon from '../ui/Icon.tsx'

export type WorkspaceTab = 'attention' | 'all' | 'sources' | 'completed' | 'archived'

/** The workspace's views as underlined tabs. Needs attention and All filter the list, so the list supplies them. */
export default function WorkspaceTabs({ active, counts, onShow }: {
  active: WorkspaceTab; counts?: { attention: number | null; all: number | null }; onShow?: (show: ListShow) => void
}) {
  const supervisor = hasCapability(useOptionalAuth()?.identity ?? null, 'case_supervisor')
  const label = (text: string, value?: number | null) => <><span className="rd-tab-text">{text}</span>{value !== undefined && <span className="rd-badge">{value ?? '—'}</span>}</>
  const link = (tab: WorkspaceTab, href: string, text: string) => <a key={tab} aria-current={active === tab ? 'page' : undefined} href={href}>{label(text)}</a>
  return <nav aria-label="Workspace views" className="workspace-views">
    <div className="rd-seg">
    {onShow && counts
      ? <div role="group" aria-label="Attention filter">
        <button type="button" aria-pressed={active === 'attention'} onClick={() => onShow('attention')}>{label('Needs attention', counts.attention)}</button>
        <button type="button" aria-pressed={active === 'all'} onClick={() => onShow('all')}>{label('All', counts.all)}</button>
      </div>
      : <div role="group" aria-label="Current work">
        <a href="/?view=workspace">{label('Needs attention')}</a>
        <a href="/?view=workspace&show=all">{label('All')}</a>
      </div>}
    {supervisor && link('completed', '/?view=workspace&history=completed', 'Completed history')}
    {supervisor && link('archived', '/?view=workspace&history=archived', 'Archived')}
    </div>
    <a className="workspace-sources-link" href="/?view=workspace&queue=sources" aria-current={active === 'sources' ? 'page' : undefined}>
      <Icon name="compare" size={16} />Payment sources<Icon name="arrow" size={14} />
    </a>
  </nav>
}
