import type { Account } from '../api/accounts.ts'
import { capabilityLabels } from '../auth/access.ts'
import Icon from '../ui/Icon.tsx'
import AnimatedCheck from '../ui/AnimatedCheck.tsx'

const labels: Record<string, string> = capabilityLabels
export const accessLabel = (capability: string) => labels[capability] ?? capability.replace(/_/g, ' ')
export const accessOf = (account: Account) => account.capabilities.map(accessLabel).join(' · ') || 'No access granted'
export const accessDescriptions: Record<string, string> = {
  operations: 'Work with your team’s payment cases, imports, payroll and insights.',
  account_admin: 'Manage account status and shared policy changes.',
  ea_rule_admin: 'Review and publish EA calculation rules.',
  case_supervisor: 'Use supervisor actions within Operations.',
}

export function AccountAvatar({ account, large = false }: { account: Account; large?: boolean }) {
  const initials = (account.display_name || account.username).trim().split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase()
  return <span className={`account-directory-avatar${large ? ' is-large' : ''}${!account.active ? ' is-inactive' : ''}`} aria-hidden="true">{initials}</span>
}

export function AccountStatus({ active }: { active: boolean }) {
  return <span className={`account-state-badge${active ? ' is-active' : ''}`}><i aria-hidden="true" />{active ? 'Active' : 'Inactive'}</span>
}

export function AccountAccess({ account }: { account: Account }) {
  return <div className={`account-access-tags${!account.active ? ' is-inactive' : ''}`}>{account.capabilities.length ? account.capabilities.map(capability => <span key={capability}>{accessLabel(capability)}</span>) : <span className="is-empty">No access granted</span>}</div>
}

export type AccountBanner = { tone: 'success' | 'info' | 'warning' | 'danger'; title: string; text: string }
export function AccountFeedback({ banner, onDismiss }: { banner: AccountBanner; onDismiss?: () => void }) {
  return <div key={banner.title} className={`account-feedback is-${banner.tone}`} role={banner.tone === 'danger' || banner.tone === 'warning' ? 'alert' : 'status'}>
    {banner.tone === 'success' ? <AnimatedCheck size={35} animate /> : banner.tone === 'info' ? <Icon name="info" size={21} /> : <span className="account-warning-emoji" aria-hidden="true">⚠️</span>}
    <div><strong>{banner.title}</strong><p>{banner.text}</p></div>
    {onDismiss && <button type="button" aria-label="Dismiss account update" onClick={onDismiss}><Icon name="close" size={16} /></button>}
  </div>
}
