export const actions = ['stage', 'outcome', 'add-blocker', 'edit-blocker', 'resolve-blocker', 'review-blocker', 'withdraw-blocker'] as const
export type WorkflowDraft = {
  action: typeof actions[number]; version: number; stage: string; source: string; reference: string
  note: string; reason: string; description: string; blockerId: string
  evidence: string; blockerKind: 'ordinary' | 'business_exception'; decision: 'approve' | 'request_changes'; submissionId: string
  evidenceIds: string[]
  /** Guided stage question: the user's answer, method and per-method inputs, kept while switching methods. */
  confirmation?: StageConfirmation
}
export type StageConfirmation = { answer: '' | 'yes' | 'waiting'; method: '' | 'message' | 'system' | 'other'; values: Record<string, string>; context: string }
export const blankWorkflow = (version: number): WorkflowDraft => ({ action: 'stage', version, stage: '', source: '', reference: '', note: '', reason: '', description: '', blockerId: '', evidence: '', evidenceIds: [], blockerKind: 'ordinary', decision: 'approve', submissionId: '' })
export const hasWorkflowContent = (draft: WorkflowDraft) => [draft.stage, draft.source, draft.reference, draft.note, draft.reason, draft.description, draft.blockerId, draft.evidence].some(Boolean) || !!draft.evidenceIds?.length
  || !!draft.confirmation && (!!draft.confirmation.method || !!draft.confirmation.context || Object.values(draft.confirmation.values).some(Boolean))
const KEY = 'donut.workflow-drafts.v1'
type Entry = { userId: string; caseId: number; draft: WorkflowDraft }
let memory: Entry[] = []
function read(): Entry[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? 'null')
    if (value === null) return memory
    if (!Array.isArray(value)) return []
    return value.filter((item): item is Entry => item && typeof item.userId === 'string' && Number.isSafeInteger(item.caseId)
      && item.draft && actions.includes(item.draft.action) && Number.isSafeInteger(item.draft.version)
      && ['stage', 'source', 'reference', 'note', 'reason', 'description', 'blockerId'].every(key => typeof item.draft[key] === 'string'))
  } catch { return memory }
}
function write(entries: Entry[]) {
  memory = entries
  try { if (entries.length) sessionStorage.setItem(KEY, JSON.stringify(entries)); else sessionStorage.removeItem(KEY) } catch { /* Same-tab memory recovery remains available. */ }
}
export const loadWorkflowDraft = (userId: string, caseId: number) => { const draft = read().find(item => item.userId === userId && item.caseId === caseId)?.draft; return draft ? { ...blankWorkflow(draft.version), ...draft } : null }
export function saveWorkflowDraft(userId: string, caseId: number, draft: WorkflowDraft) {
  const other = read().filter(item => item.userId === userId && item.caseId !== caseId)
  write(hasWorkflowContent(draft) ? [...other, { userId, caseId, draft }] : other)
}
export const clearWorkflowDrafts = () => write([])
export const retainWorkflowDraftsForUser = (userId: string) => write(read().filter(item => item.userId === userId))
