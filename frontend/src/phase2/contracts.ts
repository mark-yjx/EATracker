import type { CaseRecord } from '../api/caseDetails.ts'
import type { PolicyServices } from '../policies/api.ts'
/** View models mapped from the versioned policy and Case APIs. */
export type CaseAvailability = {
  caseId: number
  version: number
  state: 'active' | 'deprecated'
  originalStage: string
  deprecatedAt: string | null
  deprecatedBy: string | null
  reason: string | null
  permissions: { canDeprecate: boolean; canRestore?: boolean }
}
export type DeprecateInput = { expectedVersion: number; submissionId: string; reason: string }
export type ReviewConfiguration = {
  version: number
  confirmed: boolean
  amountBasis: string | null
  currency: string | null
  threshold: string | null
  boundary: 'greater_than' | 'greater_than_or_equal' | null
  permissions: { canEdit: boolean; canConfirm?: boolean }
  updatedAt: string | null
  updatedBy: string | null
  auditReference: string | null
}
export type ReviewConfigurationInput = { expectedVersion: number; submissionId: string; threshold: string; reason: string }
export type PolicyConfirmationInput = ReviewConfigurationInput & { amountBasis: 'absolute_variance' | 'actual_payment_amount'; currency: string; boundary: 'greater_than' | 'greater_than_or_equal'; confirmationReference: string }
export type DeprecationReceipt = { id: number; deprecated: true; archived?: true }
export type LatePaymentPolicy = { version: number; configured: boolean; follow_up_after_days: number | null; day_basis: string; decision_reference: string | null; reason: string | null; updated_at: string | null; updated_by: string | null }
export type ReviewEvaluation = {
  caseId: number
  caseVersion: number
  configurationVersion: number | null
  decision: 'required' | 'not_required' | 'pending_confirmation'
  explanation: string
  evaluatedAmount: string | null
  currency: string | null
  /** Display only; approval controls remain with the existing review workflow. */
  independentReviewer: boolean
}
export interface Phase2Services {
  policySettings?: PolicyServices
  latePaymentPolicy?: { policySettings?: PolicyServices; canEdit: boolean; read(signal: AbortSignal): Promise<LatePaymentPolicy>; save(input: { expected_version: number; follow_up_after_days: number; reason: string; decision_reference: string }): Promise<LatePaymentPolicy> }
  restore?(caseId: number, input: DeprecateInput): Promise<CaseAvailability>
  availabilityFromRecord?(record: CaseRecord): CaseAvailability
  getAvailability(caseId: number, signal: AbortSignal): Promise<CaseAvailability>
  deprecate(caseId: number, input: DeprecateInput): Promise<DeprecationReceipt | CaseAvailability>
  getReviewConfiguration(signal: AbortSignal): Promise<ReviewConfiguration>
  saveReviewConfiguration(input: ReviewConfigurationInput): Promise<ReviewConfiguration>
  confirmReviewConfiguration?(input: PolicyConfirmationInput): Promise<ReviewConfiguration>
  getReviewEvaluation(caseId: number, signal: AbortSignal): Promise<ReviewEvaluation>
}
