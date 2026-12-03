import { hasCapability, type Identity } from '../api/auth.ts'

export type LiveArea = 'Workspace' | 'Reconciliation' | 'Payroll' | 'Insights' | 'Imports' | 'Accounts' | 'EA rules' | 'Settings & Policies'
export const capabilityLabels: Record<string, string> = { operations: 'Operations', case_supervisor: 'Case supervision', account_admin: 'Account administration', ea_rule_admin: 'EA rule administration' }
const areaCapabilities: Record<LiveArea, string[]> = { Workspace: ['operations'], Reconciliation: ['operations'], Payroll: ['operations'], Insights: ['operations'], Imports: ['operations'], Accounts: ['account_admin'], 'EA rules': ['ea_rule_admin'], 'Settings & Policies': ['account_admin', 'operations'] }
const areaViews: Record<LiveArea, string> = { Workspace: 'workspace', Reconciliation: 'reconciliation', Payroll: 'payroll', Insights: 'insights', Imports: 'imports', Accounts: 'accounts', 'EA rules': 'ea-rules', 'Settings & Policies': 'settings' }
export const isLiveArea = (area: string): area is LiveArea => Object.prototype.hasOwnProperty.call(areaCapabilities, area)
export const areaHref = (area: LiveArea) => `/?view=${areaViews[area]}`

export function accountAccess(identity: Identity | null) {
  const operations = hasCapability(identity, 'operations')
  const administration = hasCapability(identity, 'account_admin')
  const rules = hasCapability(identity, 'ea_rule_admin')
  const supervision = operations && hasCapability(identity, 'case_supervisor')
  return {
    label: [operations && capabilityLabels.operations, supervision && capabilityLabels.case_supervisor, administration && capabilityLabels.account_admin, rules && capabilityLabels.ea_rule_admin].filter(Boolean).join(' · ') || 'No application access',
    areas: (Object.keys(areaCapabilities) as LiveArea[]).filter(area => canOpenArea(identity, area)),
    descriptions: [operations && 'Operations: manage your team’s payment cases, imports, calculations and comments; read current policies and history.', supervision && 'Case supervision: transfer and restore cases, review exceptions and corrections, and manage payroll cycles.', administration && 'Account administration: view accounts, activate or deactivate them, and publish policy changes.', rules && 'EA rule administration: review and publish EA rules.'].filter(Boolean) as string[],
  }
}

export function canOpenArea(identity: Identity | null, area: LiveArea) {
  if (area === 'Settings & Policies') return areaCapabilities[area].some(capability => hasCapability(identity, capability))
  return areaCapabilities[area].every(capability => hasCapability(identity, capability))
}

export function capabilityKey(identity: Identity | null) {
  return [...new Set(identity?.capabilities ?? [])].sort().join(',')
}

export function requestedArea(location: Pick<Location, 'pathname' | 'search'>): LiveArea | null {
  const view = new URLSearchParams(location.search).get('view')
  const areas = Object.keys(areaViews) as LiveArea[]
  return areas.find(area => location.pathname === `/${areaViews[area]}`) ?? areas.find(area => view === areaViews[area]) ?? null
}
