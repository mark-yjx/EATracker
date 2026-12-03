import { useEffect, useRef } from 'react'
import type { AllocationLine, AllocationWorkspace } from './workflow.ts'
import { reconciliationMoney } from './view.ts'

export type AllocationLineIssue = { field: 'case' | 'amount' | 'attribution'; message: string }

/** Input guidance only; the service still checks the complete group and evidence. */
export function allocationLineIssue(line: AllocationLine, index: number, lines: AllocationLine[], workspace: AllocationWorkspace): AllocationLineIssue | null {
  const candidate = workspace.candidates.find(item => item.case_id === line.case_id)
  if (!candidate) return { field: 'case', message: 'Select an authorised Case.' }
  const earlier = lines.findIndex(item => item.case_id === line.case_id)
  if (earlier < index) return { field: 'case', message: `This Case is already in line ${earlier + 1}. Choose another Case.` }
  if (!/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(line.amount) || !/[1-9]/.test(line.amount)) return { field: 'amount', message: 'Enter a positive amount with up to two decimal places.' }
  if (line.attribution_code === 'source_identifier' ? !candidate.source_attribution : !line.attribution.trim()) return { field: 'attribution', message: 'Add evidence linking this payment to the Case.' }
  return null
}

export default function AllocationLineNavigator({ lines, workspace, active, editorId, onSelect }: {
  lines: AllocationLine[]; workspace: AllocationWorkspace; active: number; editorId: string; onSelect: (index: number) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const container = list.current, selected = container?.children[active] as HTMLElement | undefined
    if (!container || !selected) return
    // Scroll only the bounded list, never the form or the underlying Case.
    const bounds = container.getBoundingClientRect(), item = selected.getBoundingClientRect()
    if (item.top < bounds.top) container.scrollTop += item.top - bounds.top
    else if (item.bottom > bounds.bottom) container.scrollTop += item.bottom - bounds.bottom
  }, [active, lines.length])
  const incomplete = lines.filter((line, index) => allocationLineIssue(line, index, lines, workspace)).length
  const amount = (line: AllocationLine) => /^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(line.amount) ? workspace.amount ? reconciliationMoney({ amount: line.amount, currency: workspace.amount.currency }) : `${line.amount} · currency unknown` : 'Amount needed'
  return <nav className="allocation-line-nav" aria-label="Allocation lines">
    <div className="allocation-line-list-heading"><strong>{lines.length} allocations</strong><span>{incomplete ? `${incomplete} need details` : 'Ready to check'}</span></div>
    <div ref={list} className="allocation-line-list">
      {lines.map((line, index) => <button type="button" key={index} aria-current={index === active ? 'true' : undefined} aria-controls={editorId} aria-label={`Edit allocation line ${index + 1}`} onClick={() => onSelect(index)}>
        <span><strong>{index + 1}. {line.case_id ? `Case #${line.case_id}` : 'Choose a Case'}</strong><b>{amount(line)}</b></span>
        <small>{allocationLineIssue(line, index, lines, workspace) ? 'Needs details' : 'Ready to check'}</small>
      </button>)}
    </div>
    <div className="allocation-line-switcher">
      <button type="button" className="button" aria-label="Previous allocation line" disabled={active === 0} onClick={() => onSelect(active - 1)}>‹</button>
      <select aria-label="Allocation line to edit" aria-controls={editorId} value={active} onChange={event => onSelect(Number(event.target.value))}>
        {lines.map((line, index) => <option key={index} value={index}>{index + 1} / {lines.length} · {line.case_id ? `#${line.case_id}` : 'Choose Case'} · {amount(line)}{allocationLineIssue(line, index, lines, workspace) ? ' · Needs details' : ''}</option>)}
      </select>
      <button type="button" className="button" aria-label="Next allocation line" disabled={active === lines.length - 1} onClick={() => onSelect(active + 1)}>›</button>
    </div>
  </nav>
}
