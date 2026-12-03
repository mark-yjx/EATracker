import type { Account } from '../api/accounts.ts'
import Icon from '../ui/Icon.tsx'
import ResponsiveDialog from '../ui/ResponsiveDialog.tsx'
import HelpPopover from '../ui/HelpPopover.tsx'
import { AccountAvatar, AccountStatus, accessDescriptions, accessLabel } from './accountPresentation.tsx'

export default function AccountDetails({ account, self, protectedAdmin, editable, onClose, onChangeStatus, returnFocus }: {
  account: Account; self: boolean; protectedAdmin: boolean; editable: boolean
  onClose: () => void; onChangeStatus: () => void; returnFocus: HTMLElement | null
}) {
  return <ResponsiveDialog open title="Account details" onClose={onClose} returnFocus={returnFocus} wide footer={<div className="account-dialog-actions"><span>{protectedAdmin ? 'Last active administrator · protected' : 'Account access'}</span><button type="button" className="button" onClick={onClose}>Close</button><button type="button" className={`button${account.active ? ' account-deactivate-button' : ' primary'}`} disabled={!editable || protectedAdmin} onClick={onChangeStatus}><Icon name={account.active ? 'lock' : 'check'} size={16} />{account.active ? 'Deactivate account' : 'Re-enable account'}</button></div>}>
    <article className="account-detail-view">
      <header className="account-detail-identity"><AccountAvatar account={account} large /><div><h3>{account.display_name || account.username}{self && <span className="account-self-label">You</span>}</h3><p>{account.username}</p><AccountStatus active={account.active} /></div></header>
      <div className="account-detail-summary"><div><span>Sign-in status</span><strong>{account.active ? 'Account active' : 'Sign-in disabled'}</strong></div><div><span>Operations team</span><strong>{account.operations_team_id ? 'Team assigned' : 'No team assigned'}</strong></div></div>
      <section className="account-detail-access"><h3>Assigned access<HelpPopover title="How assigned access works"><p>Access is based on the capabilities assigned to this account. Inactive accounts keep their assignments and historical attribution, but cannot sign in.</p><p>Account creation, password changes and access assignment are managed by the environment owner.</p></HelpPopover></h3>
        {account.capabilities.length ? <ul>{account.capabilities.map(capability => <li key={capability}><span className="account-capability-icon"><Icon name={capability.includes('admin') ? 'shield' : capability === 'operations' ? 'grid' : 'person'} size={17} /></span><div><strong>{accessLabel(capability)}</strong>{accessDescriptions[capability] && <p>{accessDescriptions[capability]}</p>}</div></li>)}</ul> : <p className="account-detail-empty">No application access is currently assigned.</p>}
      </section>
      {(protectedAdmin || self) && <div className="account-protection-note"><Icon name="shield" size={18} /><div><strong>{protectedAdmin ? 'Last active administrator' : 'Your signed-in account'}</strong><p>{protectedAdmin ? 'At least one active account administrator is required. This account cannot be deactivated.' : 'Deactivating this account will also sign you out.'}</p></div></div>}
      <details className="account-record-details"><summary><Icon name="info" size={15} />Account record<Icon name="chevron" size={14} /></summary><dl><div><dt>Account ID</dt><dd>{account.id}</dd></div><div><dt>Version</dt><dd>{account.version}</dd></div><div><dt>Team ID</dt><dd>{account.operations_team_id ?? 'Not assigned'}</dd></div></dl></details>
    </article>
  </ResponsiveDialog>
}
