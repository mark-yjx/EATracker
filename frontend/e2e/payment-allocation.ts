import { expect, type APIRequestContext } from '@playwright/test'

/** Apply a synthetic source row through the production allocation API workflow. */
export async function allocatePaymentToCase(
  request: APIRequestContext,
  headers: Record<string, string>,
  paymentId: string,
  caseId: number,
  amount: string,
) {
  const snapshot = await request.get(`/api/actual-payments/${paymentId}/allocation`)
  expect(snapshot.status(), await snapshot.text()).toBe(200)
  const allocation = await snapshot.json()
  const draftId = crypto.randomUUID()
  const saved = await request.put(`/api/actual-payments/${paymentId}/allocation-drafts/${draftId}`, {
    headers,
    data: {
      expected_version: 0,
      operation_id: crypto.randomUUID(),
      fields: {
        source_token: allocation.source_token,
        allocation_version: allocation.version,
        currency: 'AUD',
        lines: [{ case_id: caseId, amount, attribution: `Synthetic allocation for Case ${caseId}` }],
        reason: 'Synthetic E2E allocation with explicit Case attribution.',
      },
    },
  })
  expect(saved.status(), await saved.text()).toBe(200)
  const submitted = await request.post(`/api/allocation-drafts/${draftId}/proposals`, {
    headers,
    data: { expected_draft_version: 1, operation_id: crypto.randomUUID() },
  })
  expect(submitted.status(), await submitted.text()).toBe(201)
  const applied = await request.post(
    `/api/allocation-proposals/${(await submitted.json()).resource_id}/apply`,
    { headers, data: { expected_event_version: 1, operation_id: crypto.randomUUID() } },
  )
  expect(applied.status(), await applied.text()).toBe(200)
}
