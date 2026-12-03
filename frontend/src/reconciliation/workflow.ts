import type { Money } from './view.ts'

/** Versioned 04/02 integration model. Routes are advertised by the backend, never guessed. */
export type FieldCheck = { key: string; label: string; expected: string | null; actual: string | null; value_type?: 'date' | 'timestamp'; status: 'match' | 'mismatch' | 'unknown' | 'not_comparable' | 'accepted_difference'; explanation: string }
export type DetailedComparison = {
  case_id: number; case_version: number; current: boolean
  sections: { key: 'identity' | 'money' | 'timing' | 'evidence'; fields: FieldCheck[] }[]
  monetary_result: string; handling_status: string; stage: string
  references: { label: string; value: string }[]
  /** Exact saved Above EA amount; absent from older servers. */
  expected_amount?: Money | null
}
export type AllocationLine = { case_id: number; amount: string; attribution: string; attribution_code?: 'source_identifier' | 'supporting_evidence' }
export type AllocationDraft = { id: string; version: number; source_version: string; allocation_version: number; lines: AllocationLine[]; reason: string; based_on_proposal_id?: string | null }
export type CaseImpact = { case_id: number; subject: string; expected: Money | null; before: Money | null; after: Money | null; variance: Money | null; state_effect: string; reason: string; changed: boolean; archived: boolean }
export type GroupPreview = {
  id: string; draft_version: number; source_version: string; allocation_version: number
  remaining: Money; allocated: Money; cases: CaseImpact[]; requires_review: boolean
  issues: string[]; can_confirm: boolean
}
export type Proposal = {
  id: string; version: number; state: 'pending' | 'returned' | 'rejected' | 'preserved' | 'applied' | 'withdrawn' | 'needs_update'
  submitter_id: string; editor_ids: string[]; preview: GroupPreview
  permissions: { approve: boolean; return_changes: boolean; reject: boolean; preserve_original: boolean; withdraw: boolean }
  independence_error: string | null; decision_reason: string | null
  lines?: AllocationLine[]; reason?: string
}
export type AllocationWorkspace = {
  payment_id: string; source_version: string; allocation_version: number; source_label: string; source_reference: string
  amount: Money | null; allocated: Money | null; remaining: Money | null; source_state: 'usable' | 'conflict' | 'needs_classification'
  source_explanation: string; current_lines: AllocationLine[]; candidates: { case_id: number; subject: string; expected: Money | null; confirmed: Money | null; source_attribution?: string | null }[]
  draft: AllocationDraft | null; proposals: Proposal[]; can_edit: boolean
}
export type LifecycleAction = { allowed: boolean; explanation: string; evidence: { id: string; label: string }[] }
export type LifecycleActions = { case_id: number; case_version: number; record_paid: LifecycleAction; complete: LifecycleAction; reopen?: LifecycleAction & { can_invalidate_payment?: boolean } }
export type OperationResult = { id: string; state: 'pending' | 'unknown' | 'succeeded' | 'failed'; message: string }
export type WorkflowAdvertisement = {
  version: 'phase3-v1'
  /** Relative same-origin endpoints explicitly advertised for this actor/resource. */
  workspace: string; save_draft: string; preview: string; confirm: string; review: string; operations: string
  compare?: string
  lifecycle_actions?: string; record_paid?: string; complete?: string; reopen?: string; lifecycle_operations?: string
}
export interface WorkflowServices {
  workspace(signal?: AbortSignal): Promise<AllocationWorkspace>
  saveDraft(input: { operation_id: string; expected_draft_version: number; draft_id: string | null; source_version: string; allocation_version: number; lines: AllocationLine[]; reason: string; action_code?: 'allocate_payment' | 'correct_allocation'; based_on_proposal_id?: string | null }): Promise<AllocationDraft>
  preview(draft: AllocationDraft, signal?: AbortSignal): Promise<GroupPreview>
  confirm(input: { operation_id: string; preview_id: string; draft_id: string; expected_draft_version: number }): Promise<OperationResult>
  review(input: { operation_id: string; proposal_id: string; expected_version: number; decision: ReviewDecision; reason: string }): Promise<OperationResult>
  operation(id: string, signal?: AbortSignal): Promise<OperationResult>
  compare?(input: { operation_id: string; expected_case_version: number; reason?: string }): Promise<OperationResult>
  lifecycle?(signal?: AbortSignal): Promise<LifecycleActions>
  recordPaid?(input: { operation_id: string; expected_version: number; evidence_ids: string[]; reason?: string; action_code?: 'record_final_payment' }): Promise<OperationResult>
  complete?(input: { operation_id: string; expected_version: number; reason?: string; action_code?: 'complete_reconciliation' }): Promise<OperationResult>
  reopen?(input: { operation_id: string; expected_version: number; reason: string; payment_invalidated: boolean }): Promise<OperationResult>
}
export type LifecycleServices = Pick<WorkflowServices, 'operation' | 'lifecycle' | 'recordPaid' | 'complete' | 'reopen'>
export type ReviewDecision = 'approve' | 'return_changes' | 'reject' | 'preserve_original' | 'withdraw'
