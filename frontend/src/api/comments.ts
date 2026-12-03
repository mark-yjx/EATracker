import { request } from './http.ts'

export type CaseComment = {
  id: number
  case_id: number
  body: string | null
  author_user_id: string
  author_display_name: string | null
  created_at: string
  updated_at: string
  version: number
  is_edited: boolean
  is_withdrawn: boolean
  withdrawn_at: string | null
  replaces_comment_id: number | null
  replaced_by_comment_id: number | null
  /** Absent when the server does not support reactions yet. */
  reactions?: CommentReaction[]
}

export const REACTIONS = [
  { key: '+1', emoji: '👍', label: 'Thumbs up' },
  { key: '-1', emoji: '👎', label: 'Thumbs down' },
  { key: 'laugh', emoji: '😄', label: 'Laugh' },
  { key: 'hooray', emoji: '🎉', label: 'Hooray' },
  { key: 'confused', emoji: '😕', label: 'Confused' },
  { key: 'heart', emoji: '❤️', label: 'Heart' },
  { key: 'rocket', emoji: '🚀', label: 'Rocket' },
  { key: 'eyes', emoji: '👀', label: 'Eyes' },
] as const
export type ReactionKey = typeof REACTIONS[number]['key']
export type CommentReaction = { reaction: ReactionKey; count: number; reacted: boolean }

export type CommentPage = { items: CaseComment[]; total: number; limit: number; offset: number }
export type CommentVersion = {
  version: number
  kind: 'created' | 'edited' | 'withdrawn'
  body: string | null
  actor_user_id: string
  actor_display_name: string | null
  occurred_at: string
}

const path = (caseId: number) => `/api/cases/${caseId}/comments`
export const listComments = (caseId: number, limit = 25, offset = 0, signal?: AbortSignal) =>
  request<CommentPage>('GET', `${path(caseId)}?limit=${limit}&offset=${offset}`, { signal })
export const addComment = (caseId: number, body: string, replacesCommentId?: number) =>
  request<CaseComment>('POST', path(caseId), { body: replacesCommentId === undefined ? { body } : { body, replaces_comment_id: replacesCommentId } })
export const editComment = (caseId: number, commentId: number, version: number, body: string) =>
  request<CaseComment>('PATCH', `${path(caseId)}/${commentId}`, { body: { expected_version: version, body } })
export const withdrawComment = (caseId: number, commentId: number, version: number) =>
  request<CaseComment>('PATCH', `${path(caseId)}/${commentId}`, { body: { expected_version: version, withdrawn: true } })
export const listCommentVersions = (caseId: number, commentId: number, signal?: AbortSignal) =>
  request<CommentVersion[]>('GET', `${path(caseId)}/${commentId}/versions`, { signal })
/** Gives or takes back the signed-in colleague's reaction. Repeating either is harmless. */
export const setReaction = (caseId: number, commentId: number, reaction: ReactionKey, on: boolean) =>
  request<CaseComment>(on ? 'PUT' : 'DELETE', `${path(caseId)}/${commentId}/reactions/${encodeURIComponent(reaction)}`)
