import { request } from './http.ts'

// Contract: docs/accounts-api.md (EA-32). Requires the account_admin capability.

export type Account = {
  id: string
  username: string
  display_name: string
  active: boolean
  version: number
  operations_team_id: string | null
  capabilities: string[]
}

export type StatusChange = { active: boolean; expected_version: number; reason: string }

export const listAccounts = (limit = 100, offset = 0, signal?: AbortSignal) =>
  request<Account[]>('GET', `/api/accounts?limit=${limit}&offset=${offset}`, { signal })

export const setAccountStatus = (id: string, change: StatusChange) =>
  request<Account>('PATCH', `/api/accounts/${encodeURIComponent(id)}/status`, { body: change })
