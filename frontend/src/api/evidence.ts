import { request, requestBlob } from './http.ts'

export type EvidenceFile = { id: string; version: number; filename: string; media_type: string; size_bytes: number; sha256: string; uploaded_by_user_id: string; uploaded_at: string }
const path = (caseId: number) => `/api/cases/${caseId}/evidence`
export const listEvidence = (caseId: number, signal?: AbortSignal) => request<EvidenceFile[]>('GET', path(caseId), { signal })
export const uploadEvidence = (caseId: number, file: File, signal?: AbortSignal) => request<EvidenceFile>('POST', `${path(caseId)}?filename=${encodeURIComponent(file.name)}`, { file, signal, headers: { 'Content-Type': file.type || (/\.pdf$/i.test(file.name) ? 'application/pdf' : /\.png$/i.test(file.name) ? 'image/png' : 'image/jpeg') } })
export async function evidencePreview(caseId: number, id: string, page: number, signal?: AbortSignal) {
  let pages = 1
  const blob = await requestBlob(`${path(caseId)}/${encodeURIComponent(id)}/preview?page=${page}`, signal, headers => {
    pages = Number(headers.get('X-Preview-Pages'))
  })
  if (!Number.isInteger(pages) || pages < page || pages > 200 || !['image/png', 'image/jpeg'].includes(blob.type)) {
    throw new Error('This file could not be displayed as a private preview.')
  }
  return { blob, pages }
}
