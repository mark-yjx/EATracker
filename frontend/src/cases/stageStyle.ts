import type { LifecycleStage } from './lifecycle.ts'

// Palette A (22 Oct): stages are progress, not alarms, so every stage is neutral grey and the
// position ("4/6") carries the meaning. Colour is reserved for attention severity.
const NEUTRAL_INK = '#25313d'
const NEUTRAL_SURFACE = '#eef2f5'

/** Presentation only. Permissions and transitions remain server-owned. */
export const stageStyles = {
  Requested: { label: 'Requested', className: 'stage-requested', foreground: NEUTRAL_INK, background: NEUTRAL_SURFACE },
  Approved: { label: 'Approved', className: 'stage-approved', foreground: NEUTRAL_INK, background: NEUTRAL_SURFACE },
  'Submitted to HR': { label: 'Submitted to HR', className: 'stage-submitted', foreground: NEUTRAL_INK, background: NEUTRAL_SURFACE },
  'Payroll Processing': { label: 'Payroll Processing', className: 'stage-processing', foreground: NEUTRAL_INK, background: NEUTRAL_SURFACE },
  Paid: { label: 'Paid', className: 'stage-paid', foreground: NEUTRAL_INK, background: NEUTRAL_SURFACE },
  Reconciled: { label: 'Reconciled', className: 'stage-reconciled', foreground: NEUTRAL_INK, background: NEUTRAL_SURFACE },
} satisfies Record<LifecycleStage, { label: string; className: string; foreground: string; background: string }>

export function stageStyle(stage: string) {
  return Object.prototype.hasOwnProperty.call(stageStyles, stage) ? stageStyles[stage as LifecycleStage]
    : { label: `Unknown stage: ${stage}`, className: 'stage-unknown', foreground: NEUTRAL_INK, background: NEUTRAL_SURFACE }
}
export const stageColors = (stage: string) => {
  const style = stageStyle(stage)
  return { '--stage-ink': style.foreground, '--stage-surface': style.background }
}
