import { request } from '../api/http.ts'
import type { WorkflowAdvertisement, WorkflowServices, AllocationWorkspace, AllocationDraft, GroupPreview, OperationResult, LifecycleActions, LifecycleServices } from './workflow.ts'

function path(value: string): string {
  if (!/^\/api\/[a-zA-Z0-9_/?=&%.-]+$/.test(value) || /(?:\/\/|\.\.|%2f|%5c|%2e)/i.test(value)) throw new Error('Invalid workflow endpoint. Refresh the Case.')
  return value
}
/** No speculative calls to 02's unpublished routes. Only enable an advertised contract. */
export function createWorkflowServices(advertised: WorkflowAdvertisement): WorkflowServices {
  if (advertised.version !== 'phase3-v1') throw new Error('Unsupported payment workflow version.')
  const routes = Object.fromEntries(Object.entries(advertised).filter(([key]) => key !== 'version').map(([key, value]) => [key, path(value)]))
  const services: WorkflowServices = {
    workspace: signal => request<AllocationWorkspace>('GET', routes.workspace, { signal }),
    saveDraft: body => request<AllocationDraft>('PUT', routes.save_draft, { body }),
    preview: (draft, signal) => request<GroupPreview>('POST', routes.preview, { signal, body: { draft_id: draft.id, expected_draft_version: draft.version } }),
    confirm: body => request<OperationResult>('POST', routes.confirm, { body }),
    review: body => request<OperationResult>('POST', routes.review, { body }),
    operation: (id, signal) => request<OperationResult>('GET', `${routes.operations}${routes.operations.includes('?') ? '&' : '?'}operation_id=${encodeURIComponent(id)}`, { signal }),
  }
  if (routes.lifecycle_actions) services.lifecycle = signal => request<LifecycleActions>('GET', routes.lifecycle_actions, { signal })
  if (routes.record_paid) services.recordPaid = body => request<OperationResult>('POST', routes.record_paid, { body })
  if (routes.complete) services.complete = body => request<OperationResult>('POST', routes.complete, { body })
  if (routes.reopen) services.reopen = body => request<OperationResult>('POST', routes.reopen, { body })
  if (routes.compare) services.compare = body => request<OperationResult>('POST', routes.compare, { body })
  return services
}

/** Shared source-page entry to the same ledger workflow used by Case detail. */
export function createPaymentWorkflowServices(paymentId: string): WorkflowServices {
  if (!/^[a-zA-Z0-9-]+$/.test(paymentId)) throw new Error('Invalid payment source.')
  const base = `/api/actual-payments/${paymentId}/workflow`
  return createWorkflowServices({ version: 'phase3-v1', workspace: `${base}/workspace`, save_draft: `${base}/draft`, preview: `${base}/preview`, confirm: `${base}/confirm`, review: `${base}/review`, operations: '/api/payment-workflow-operations' })
}

/** Published Case lifecycle routes remain usable before an allocation comparison exists. */
export function createLifecycleServices(caseId: number): LifecycleServices {
  if (!Number.isSafeInteger(caseId) || caseId <= 0) throw new Error('Invalid Case.')
  const base = `/api/cases/${caseId}`
  return {
    lifecycle: signal => request<LifecycleActions>('GET', `${base}/financial-actions`, { signal }),
    recordPaid: body => request<OperationResult>('POST', `${base}/payment-completion`, { body }),
    complete: body => request<OperationResult>('POST', `${base}/reconciliation-completion`, { body }),
    reopen: body => request<OperationResult>('POST', `${base}/reconciliation-reopen`, { body }),
    operation: (id, signal) => request<OperationResult>('GET', `/api/case-financial-operations/${encodeURIComponent(id)}`, { signal }),
  }
}
