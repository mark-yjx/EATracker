import { request } from './http.ts'

export type RuleState = 'draft' | 'validated' | 'publish_pending' | 'published' | 'retired'
export type SupervisorRule = {
  id: number
  version: string
  ea_rate: string
  effective_from: string
  effective_to: string
  business_validation_status: 'confirmed' | 'demonstrator' | 'pending'
  source_reference: string | null
  formula_version: string
  rounding_version: string
  supersedes_rule_id: number | null
  lifecycle_state: RuleState
  lifecycle_version: number
  created_at: string
}
export type RuleLifecycle = {
  lifecycle_version: number
  action: 'created' | 'validated' | 'published' | 'retired'
  actor_user_id: string
  occurred_at: string
  reason: string
  validation_evidence: Record<string, unknown> | null
}
export type CheckpointStatus = {
  storage_mode: 'disabled' | 'moto' | 's3'
  status: 'disabled' | 'failed' | 'pending' | 'anchored' | 'empty'
  chain_id: string | null
  entry_count: number
  pending_count: number
  anchored_count: number
  failed_count: number
  status_source: string
}
export type RuleDraft = {
  version: string
  ea_rate: string
  effective_from: string
  effective_to: string
  business_validation_status: 'confirmed' | 'demonstrator' | 'pending'
  source_reference: string
  reason: string
}
export type RuleAction = { expected_lifecycle_version: number; reason: string }
const base = '/api/supervisor/ea-rules'

export const listSupervisorRules = (signal?: AbortSignal) => request<SupervisorRule[]>('GET', base, { signal })
export const createSupervisorRule = (body: RuleDraft) => request<SupervisorRule>('POST', base, { body })
export const validateSupervisorRule = (id: number, body: RuleAction) => request<SupervisorRule>('POST', `${base}/${id}/validate`, { body })
export const publishSupervisorRule = (id: number, body: RuleAction) => request<SupervisorRule>('POST', `${base}/${id}/publish`, { body })
export const retireSupervisorRule = (id: number, body: RuleAction) => request<SupervisorRule>('POST', `${base}/${id}/retire`, { body })
export const supersedeSupervisorRule = (id: number, body: RuleDraft & RuleAction) => request<SupervisorRule>('POST', `${base}/${id}/supersede`, { body })
export const listRuleLifecycle = (id: number, signal?: AbortSignal) => request<RuleLifecycle[]>('GET', `${base}/${id}/history`, { signal })
export const getCheckpointStatus = (signal?: AbortSignal) => request<CheckpointStatus>('GET', `${base}/checkpoint-status`, { signal })
