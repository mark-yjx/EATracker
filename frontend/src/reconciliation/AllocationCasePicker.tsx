import { useEffect, useId, useRef, useState } from 'react'
import type { AllocationWorkspace } from './workflow.ts'
import { reconciliationMoney } from './view.ts'

type Candidate = AllocationWorkspace['candidates'][number]

export default function AllocationCasePicker({ label, value, candidates, currentCaseId, allocatedCaseIds, onChange, compact = false, invalid = false, describedBy }: {
  label: string; value: number; candidates: Candidate[]; currentCaseId?: number
  allocatedCaseIds: number[]; onChange: (caseId: number) => void
  compact?: boolean; invalid?: boolean; describedBy?: string
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const trigger = useRef<HTMLButtonElement>(null)
  const optionsPanel = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => { if (open) search.current?.focus() }, [open])
  const selected = candidates.find(item => item.case_id === value)
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean)
  const results = candidates.filter(item => {
    const text = `#${item.case_id} ${item.subject}`.toLocaleLowerCase()
    return terms.every(term => text.includes(term)) && (filter === 'all' || (filter === 'current' ? item.case_id === currentCaseId : allocatedCaseIds.includes(item.case_id)))
  }).sort((a, b) => Number(b.case_id === currentCaseId) - Number(a.case_id === currentCaseId) || b.case_id - a.case_id)
  function close() { setOpen(false); trigger.current?.focus({ preventScroll: true }) }
  return <div className="allocation-case-picker" onKeyDown={event => {
    if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    if (compact && open && event.key === 'Tab') {
      const items = Array.from(optionsPanel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled)') ?? [])
      const first = items[0], last = items.at(-1)
      event.stopPropagation()
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus({ preventScroll: true }) }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus({ preventScroll: true }) }
    }
  }}>
    <span id={`${id}-label`} className="allocation-case-label">{label}</span>
    <button ref={trigger} type="button" className="allocation-case-trigger" aria-labelledby={`${id}-label ${id}-selection`} aria-expanded={open} aria-controls={`${id}-panel`} aria-invalid={invalid || undefined} aria-describedby={describedBy} onClick={() => { setOpen(!open); setQuery(''); setFilter('all') }}>
      <span id={`${id}-selection`}>{selected ? `#${selected.case_id} · ${selected.subject}` : value ? `#${value} · Case unavailable` : 'Select a Case'}</span>
      <span className="allocation-case-trigger-hint">{value === currentCaseId ? 'Current page · ' : ''}{open ? 'Close' : 'Choose'} ▾</span>
    </button>
    {open && <section ref={optionsPanel} id={`${id}-panel`} className={`allocation-case-options${compact ? ' is-compact' : ''}`} aria-label={`Choose ${label}`} role={compact ? 'dialog' : undefined} aria-modal={compact || undefined}>
      <div className="allocation-case-controls">
        <label>Search cases<input ref={search} type="search" placeholder="Case number or title" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} /></label>
        <label>Filter cases<select value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="all">All authorised cases</option>
          {currentCaseId !== undefined && <option value="current">Current page only</option>}
          <option value="allocated">Allocated from this source</option>
        </select></label>
      </div>
      <p className="allocation-case-count" role="status">{results.length} {results.length === 1 ? 'case' : 'cases'}{currentCaseId !== undefined && filter === 'all' ? ' · Current page first' : ''}</p>
      <div className="allocation-case-results">
        {results.map(item => <button type="button" key={item.case_id} className="allocation-case-option" aria-pressed={item.case_id === value} onClick={() => { onChange(item.case_id); close() }}>
          <span className="allocation-case-title">#{item.case_id} · {item.subject}</span>
          <span className="allocation-case-meta">Expected {reconciliationMoney(item.expected)} · Confirmed {reconciliationMoney(item.confirmed)}</span>
          {(item.case_id === currentCaseId || item.case_id === value) && <span className="allocation-case-badge">{[item.case_id === currentCaseId && 'Current page', item.case_id === value && 'Selected'].filter(Boolean).join(' · ')}</span>}
        </button>)}
        {!results.length && <p>No cases match. Try another name, number or filter.</p>}
      </div>
      <button type="button" className="button" onClick={close}>Close case picker</button>
    </section>}
  </div>
}
