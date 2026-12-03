import { request } from '../api/http.ts'

export type Kind = 'review' | 'late_payment' | 'ps_code'
export type Values = { kind: Kind; amount_basis?: string | null; currency?: string | null; threshold?: string | null; boundary?: string | null; confirmation_reference?: string | null; follow_up_after_days?: number | null; required_from_stage?: string | null; decision_reference?: string | null }
export type Revision = { kind: Kind; version: number; values: Values; reason: string | null; created_at: string | null; effective_at: string | null; changed_by_user_id: string | null; status: 'unconfigured' | 'effective' | 'scheduled' | 'superseded' }
export type Catalog = { policies: Revision[]; latest_versions: Record<Kind, number>; effective_versions: Record<Kind, number>; scheduled: Revision[]; permissions: { can_edit: boolean } }
export type PreviewInput = { expected_draft_version: number; expected_policy_version: number; values: Values; reason: string; effective_at: string | null }
export type Preview = { id: string; draft_id: string; draft_version: number; policy_kind: Kind; expected_version: number; before_values: Values; proposed_values: Values; impact: { affected_count: number; basis: string; affected_open_cases: { case_id: number; case_version: number; stage: string }[]; completed_cases_changed: boolean; evaluated_at: string }; preview_sha256: string; reason: string; created_at: string; expires_at: string; effective_at: string | null }
export type Publication = { submission_id: string; preview_id: string; policy_kind: Kind; version: number; effective_at: string; created_at: string }
export type PublishInput = { submission_id: string; preview_sha256: string; confirmed: true }
export interface PolicyServices {
  catalog(signal?: AbortSignal): Promise<Catalog>
  history(kind: Kind, offset: number, signal?: AbortSignal): Promise<Revision[]>
  preview(draft: string, input: PreviewInput): Promise<Preview>
  readPreview(id: string): Promise<Preview>
  publish(id: string, input: PublishInput): Promise<Publication>
}
const base = '/api/settings/policies'
export const policyServices: PolicyServices = {
  catalog: signal => request('GET', base, { signal }),
  history: (kind, offset, signal) => request('GET', `${base}/${kind}/history?limit=100&offset=${offset}`, { signal }),
  preview: (id, body) => request('POST', `${base}/drafts/${encodeURIComponent(id)}/preview`, { body }),
  readPreview: id => request('GET', `${base}/previews/${encodeURIComponent(id)}`),
  publish: (id, body) => request('POST', `${base}/previews/${encodeURIComponent(id)}/publish`, { body }),
}
