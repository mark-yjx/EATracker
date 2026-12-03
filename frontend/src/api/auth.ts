import { request } from './http.ts'

export type Identity = {
  user: { id: string; username: string; display_name: string; active: boolean }
  operations_team_id: string | null
  capabilities: string[]
  session_timing?: { warning_seconds?: number; idle_remaining_seconds: number; absolute_remaining_seconds: number }
}

export const login = (username: string, password: string) =>
  request<Identity>('POST', '/api/auth/login', { body: { username, password } })

/** `userInitiated` marks a deliberate interaction, which may extend the idle timeout. Background calls must omit it. */
export const fetchIdentity = (userInitiated = false) =>
  request<Identity>('GET', '/api/me', { headers: userInitiated ? { 'X-User-Activity': '1' } : undefined })

export const logout = () => request<void>('POST', '/api/auth/logout')

export const hasCapability = (identity: Identity | null, capability: string) => !!identity && identity.capabilities.includes(capability)
