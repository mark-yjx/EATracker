import { getCase, type CaseRecord } from '../api/caseDetails.ts'
import { request } from '../api/http.ts'
import { policyServices } from '../policies/api.ts'
import { hasCapability, type Identity } from '../api/auth.ts'
import type { CaseAvailability, DeprecationReceipt, Phase2Services, ReviewConfiguration, ReviewEvaluation, LatePaymentPolicy } from './contracts.ts'

type PolicyWire = {
  version: number; confirmed: boolean; amount_basis: string | null; currency: string | null
  threshold: string | null; boundary: ReviewConfiguration['boundary']; permissions: { can_edit: boolean }
  updated_at: string | null; updated_by: string | null; audit_reference: string | null
}
type EvaluationWire = {
  case_id: number; case_version: number; configuration_version: number | null
  decision: ReviewEvaluation['decision']; explanation: string; evaluated_amount: string | null
  currency: string | null; independent_reviewer: boolean
}

export function createPhase2Services(identity: Identity): Phase2Services {
  // Identity comes from /api/me. Every write is independently authorised by the server.
  const canDeprecate = hasCapability(identity, 'operations')
  const availabilityFromRecord = (record: CaseRecord): CaseAvailability => ({
    caseId: record.id, version: record.version, state: (record.archived ?? record.deprecated) ? 'deprecated' : 'active',
    originalStage: record.stage, deprecatedAt: record.archived_at ?? record.deprecated_at ?? null,
    deprecatedBy: record.archived_by_display_name ?? record.deprecated_by_display_name ?? null, reason: record.archive_reason ?? record.deprecation_reason ?? null,
    // Older Case responses lack archived entirely and retain Supervisor-only
    // deprecation. Do not advertise wider actions until the new contract exists.
    permissions: { canDeprecate: canDeprecate && (typeof record.archived === 'boolean' || hasCapability(identity, 'case_supervisor')) && !(record.archived ?? record.deprecated), canRestore: canDeprecate && hasCapability(identity, 'case_supervisor') && record.archived === true },
  })
  const policy = (value: PolicyWire): ReviewConfiguration => ({
    version: value.version, confirmed: value.confirmed, amountBasis: value.amount_basis,
    currency: value.currency, threshold: value.threshold, boundary: value.boundary,
    permissions: { canEdit: value.permissions.can_edit, canConfirm: hasCapability(identity, 'account_admin') },
    updatedAt: value.updated_at, updatedBy: value.updated_by, auditReference: value.audit_reference,
  })
  return {
    policySettings: policyServices,
    latePaymentPolicy: {
      policySettings: policyServices,
      canEdit: hasCapability(identity, 'account_admin'),
      read: signal => request<LatePaymentPolicy>('GET', '/api/late-payment-policy', { signal }),
      save: body => request<LatePaymentPolicy>('PUT', '/api/late-payment-policy', { body }),
    },
    availabilityFromRecord,
    getAvailability: async (id, signal) => availabilityFromRecord(await getCase(id, signal)),
    // 03 retains /deprecate as an equivalent Archive alias. It also works before
    // 03 is merged, unlike /archive; the server still enforces its current policy.
    deprecate: (id, input) => request<DeprecationReceipt>('POST', `/api/cases/${id}/deprecate`, { body: { expected_version: input.expectedVersion, reason: input.reason } }),
    restore: async (id, input) => availabilityFromRecord(await request<CaseRecord>('POST', `/api/cases/${id}/restore`, { body: { expected_version: input.expectedVersion, reason: input.reason } })),
    getReviewConfiguration: async signal => policy(await request<PolicyWire>('GET', '/api/review-policy', { signal })),
    saveReviewConfiguration: async input => policy(await request<PolicyWire>('PUT', '/api/review-policy', { body: { expected_version: input.expectedVersion, submission_id: input.submissionId, threshold: input.threshold, reason: input.reason } })),
    confirmReviewConfiguration: async input => policy(await request<PolicyWire>('PUT', '/api/review-policy/confirmation', { body: { expected_version: input.expectedVersion, submission_id: input.submissionId, amount_basis: input.amountBasis, currency: input.currency, threshold: input.threshold, boundary: input.boundary, confirmation_reference: input.confirmationReference, reason: input.reason } })),
    getReviewEvaluation: async (id, signal) => {
      const value = await request<EvaluationWire>('GET', `/api/cases/${id}/review-evaluation`, { signal })
      return { caseId: value.case_id, caseVersion: value.case_version, configurationVersion: value.configuration_version, decision: value.decision, explanation: value.explanation, evaluatedAmount: value.evaluated_amount, currency: value.currency, independentReviewer: value.independent_reviewer }
    },
  }
}
