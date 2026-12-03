import { request, requestBlob } from './http.ts'

// Contract: docs/documents-api.md (EA-13, branch feat/EA-13-private-documents). The routes are only
// registered once the backend wires a real Case adapter, so callers must treat a missing route as "not enabled".

export type CaseDocument = {
  document_id: string
  revision_id: string
  version: number
  latest_version: number
  filename: string
  media_type: string
  size_bytes: number
  sha256: string
  page_count: number
  uploaded_by_user_id: string
  uploaded_at: string
  attached_by_user_id: string
  attached_at: string
  source: 'upload' | 'link'
  source_revision_id: string | null
}

/** First-version limits agreed for the module; the server checks them again. */
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024
export const DOCUMENT_ACCEPT = '.pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg'
export const isAcceptedFile = (file: File) => /\.(pdf|png|jpe?g)$/i.test(file.name) || ['application/pdf', 'image/png', 'image/jpeg'].includes(file.type)

const path = (caseId: number) => `/api/cases/${caseId}/documents`
export const listDocuments = (caseId: number, limit = 100, offset = 0, signal?: AbortSignal) =>
  request<CaseDocument[]>('GET', `${path(caseId)}?limit=${limit}&offset=${offset}`, { signal })
export const listDocumentVersions = (caseId: number, documentId: string, signal?: AbortSignal) =>
  request<CaseDocument[]>('GET', `${path(caseId)}/${encodeURIComponent(documentId)}/versions?limit=200&offset=0`, { signal })
export function uploadDocument(caseId: number, file: File): Promise<CaseDocument> {
  const form = new FormData()
  form.append('file', file)
  return request<CaseDocument>('POST', path(caseId), { form })
}
/** One rendered page as a PNG. Callers keep it in memory only (an object URL), never in persistent storage. */
export const documentPage = (caseId: number, documentId: string, version: number, page: number, signal?: AbortSignal) =>
  requestBlob(`${path(caseId)}/${encodeURIComponent(documentId)}/versions/${version}/pages/${page}`, signal)
