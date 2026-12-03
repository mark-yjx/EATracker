import type { CaseRecord } from '../api/caseDetails.ts'
import { blockerSummary, stageProgress } from './lifecycle.ts'

// Rules for the inline review in the workspace list. Pure functions, so they are tested without a browser.

/** At most one row is expanded. Never mutate the previous view state. */
export function toggleOpen(open: ReadonlySet<number>, id: number): Set<number> {
  return open.has(id) ? new Set() : new Set([id])
}

/** Rows that are no longer on the page cannot be open. Keeps the same Set when nothing changed. */
export function keepVisible(open: ReadonlySet<number>, visibleIds: readonly number[]): ReadonlySet<number> {
  const visible = new Set(visibleIds)
  const kept = [...open].filter(id => visible.has(id))
  return kept.length === open.size ? open : new Set(kept)
}

export type Attention =
  | { kind: 'blocker'; text: string }
  | { kind: 'missing'; text: string }
  | { kind: 'stage'; text: string }

type Reviewable = Pick<CaseRecord, 'stage' | 'is_blocked' | 'open_blockers' | 'approved_hours' | 'agreed_rate'
  | 'work_start_date' | 'work_end_date' | 'expected_pay_cycle'>

/** The inputs the Above EA calculation needs, named as the case page names them. */
export function missingInputs(record: Pick<Reviewable, 'approved_hours' | 'agreed_rate' | 'work_start_date' | 'work_end_date'>): string[] {
  return [
    record.approved_hours === null && 'hours',
    record.agreed_rate === null && 'agreed rate',
    (record.work_start_date === null || record.work_end_date === null) && 'work dates',
  ].filter((name): name is string => !!name)
}

/**
 * Why a case needs attention, from facts the case record already holds. Variance and due-date risk are
 * not here on purpose: they come from other APIs, and an absent answer must not read as "no risk".
 */
export function attentionOf(record: Reviewable): Attention[] {
  const progress = stageProgress(record.stage)
  const reasons: Attention[] = []
  if (!progress.known) reasons.push({ kind: 'stage', text: `The stage “${record.stage}” is not recognised.` })
  const blockers = blockerSummary(record.is_blocked, record.open_blockers)
  if (blockers.count) {
    const texts = record.open_blockers.map(b => b.description.trim()).filter(Boolean)
    if (texts.length) for (const text of texts) reasons.push({ kind: 'blocker', text })
    else reasons.push({ kind: 'blocker', text: 'Blocked. The reason is not recorded.' })
  }
  // Once a case is paid the inputs no longer gate anything, so asking for them would only add noise.
  if (!progress.complete && record.stage !== 'Paid') {
    const missing = missingInputs(record)
    if (missing.length) reasons.push({ kind: 'missing', text: `Missing ${missing.join(', ')}.` })
  }
  return reasons
}
