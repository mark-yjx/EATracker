import { request, requestBlob } from './http.ts'
import type { ImportBatch } from './imports.ts'

export type EmailSummary = { id: string; received_at: string; recipient: string; sender: string; subject: string; message_id: string; size_bytes: number; sha256: string; issues: string[] }
export type EmailPart = { id: string; position: number; filename: string; media_type: string; size_bytes: number; review_kind: string; text: string; issues: string[] }
export type EmailSource = EmailSummary & { status: 'review_required' | 'has_confirmed_imports'; parts: EmailPart[]; previews: { import_id: string; part_id: string | null; source_kind: string; review_note: string | null; status: string; created_at: string; case_ids: number[] }[] }
export type IntakeConfiguration = { mock_enabled: boolean; receiver_configured: boolean; recipient: string | null; smtp_mailbox_enabled?: boolean }
export type SmtpSampleKind = 'csv' | 'xlsx' | 'text' | 'duplicate'
const path = '/api/email-intake'
export const listEmails = (offset: number, signal?: AbortSignal) => request<EmailSummary[]>('GET', `${path}?limit=25&offset=${offset}`, { signal })
export const getEmail = (id: string, signal?: AbortSignal) => request<EmailSource>('GET', `${path}/${encodeURIComponent(id)}`, { signal })
export const intakeConfiguration = (signal?: AbortSignal) => request<IntakeConfiguration>('GET', `${path}/configuration`, { signal })
export const sendMockEmail = (deliveryId: string) => request<{ message_id: string; duplicate: boolean }>('POST', `${path}/mock-deliveries`, { body: { delivery_id: deliveryId } })
export const sendSmtpSample = (kind: SmtpSampleKind) => request<{ sent: number; kind: SmtpSampleKind; recipient: string }>('POST', `${path}/smtp-samples`, { body: { kind } })
export const previewEmail = (id: string, body: { part_id?: string; reviewed_csv?: string; review_note?: string }) => request<ImportBatch>('POST', `${path}/${encodeURIComponent(id)}/previews`, { body })
export const emailDownload = (id: string, partId?: string, signal?: AbortSignal) => requestBlob(`${path}/${encodeURIComponent(id)}/${partId ? `parts/${encodeURIComponent(partId)}/content` : 'original'}`, signal)
export const emailUrl = (id?: string) => `/?view=imports&source=email${id ? `&email=${encodeURIComponent(id)}` : ''}`
export const emailPreviewUrl = (emailId: string, batchId: string) => `/?view=imports&email=${encodeURIComponent(emailId)}&batch=${encodeURIComponent(batchId)}`

// Extracted candidates (Phase 3 package 01). A suggestion is never a confirmed value.
export type MaterialKind = 'expected_request' | 'actual_payment' | 'supporting_evidence' | 'unknown'
export type SourceLocation = { part_id: string; filename: string; page: number | null; row: number | null; line: number | null; cell: string | null; snippet: string }
export type ExtractedField = { raw: string; suggested: string | null; alternatives: string[]; source: SourceLocation; issues: string[] }
export type CandidateMatch = { case_id: number; payment_id: string; subject: string; evidence: string[]; conflicts: string[] }
export type ExtractionCandidate = {
  id: string; part_id: string; classification: MaterialKind; classification_reason: string
  fields: Record<string, ExtractedField[]>; issues: string[]
  match_status: 'no_match' | 'candidates' | 'unique_candidate' | 'identity_conflict'
  matches: CandidateMatch[]; proposed_case_values: Record<string, string | null>
}
export type Extraction = { message_id: string; source_sha256: string; extraction_version: string; status: 'review_required'; candidates: ExtractionCandidate[]; issues: string[] }
export type CandidatePreviewBody = { extraction_version: string; source_sha256: string; rows: { candidate_id: string; classification: 'expected_request'; values: Record<string, string | null> }[]; review_note: string }
export const getExtraction = (id: string, signal?: AbortSignal) => request<Extraction>('GET', `${path}/${encodeURIComponent(id)}/extraction`, { signal })
export const previewCandidates = (id: string, body: CandidatePreviewBody) => request<{ batch: ImportBatch; extraction_version: string; candidate_ids: string[]; issues: string[] }>('POST', `${path}/${encodeURIComponent(id)}/candidate-previews`, { body })
