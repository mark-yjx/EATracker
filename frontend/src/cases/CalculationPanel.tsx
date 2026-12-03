import Icon from '../ui/Icon.tsx'
import { formatDate, formatDateTimeSeconds, humanLabel } from '../ui/display.tsx'
import { moneyText, type Rule } from '../api/calculations.ts'
import type { CaseRecord } from '../api/caseDetails.ts'
import { inputsChanged, validationLabels } from './lifecycle.ts'
import type { Calculations } from './useCaseActions.ts'
import { LockNote } from './WorkflowPanel.tsx'

// Remove insignificant trailing zeroes for display without converting money to a float.
const operandText = (value: string) => value.replace(/(\.\d{2}\d*?)0+$/, '$1')
/** Operands read with their units: hours, hourly rates and amounts. */
const operandValue = (key: string, value: string) => key === 'approved_hours' ? `${operandText(value)} hrs`
  : key.endsWith('_rate') ? `${moneyText(operandText(value))}/hr` : moneyText(operandText(value))
/** Rates and amounts read with two decimals unless the extra digits carry value: "$45.0000" reads "$45.00". */
const rateText = (value: string) => moneyText(operandText(value))
const decimalKey = (value: string) => value.trim().replace(/^(-?)0+(?=\d)/, '$1').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
const sameDecimal = (a: string, b: string) => decimalKey(a) === decimalKey(b)
const roundingText = (rounding: { mode: string; scale: number }) => {
  const mode = /half[_ ]?up/i.test(rounding.mode) ? 'rounded half up' : /half[_ ]?even/i.test(rounding.mode) ? 'rounded half to even' : `rounded (${rounding.mode.toLowerCase().replace(/_/g, ' ')})`
  return `Each amount is ${mode} to ${rounding.scale === 2 ? 'the nearest cent' : `${rounding.scale} decimal places`}. Above EA is the agreed amount less the base EA amount.`
}
const ruleStatus = (status: Rule['business_validation_status']) => status === 'confirmed' ? 'Business confirmed' : status === 'demonstrator' ? 'Demonstration only' : 'Awaiting confirmation'

export default function CalculationPanel({ record, draftInputs, calc, locked, onEdit, onUnlock, guided = false }: {
  record: CaseRecord; draftInputs?: Pick<CaseRecord, 'approved_hours' | 'agreed_rate' | 'work_start_date' | 'work_end_date'>; calc: Calculations; locked: boolean; onEdit: () => void; onUnlock: () => void; guided?: boolean
}) {
  const { results, rules, current, error, busy, uncertain, review } = calc
  const lock = locked || busy
  const labels: Record<string, string> = { agreed_amount: 'Agreed amount', base_ea: 'Base EA', above_ea: 'Above EA', approved_hours: 'Hours', agreed_rate: 'Agreed rate', ea_rate: 'EA rate' }
  const step = (name: string) => current?.steps.find(item => item.name === name)
  const derivation = (name: string) => {
    const found = step(name)
    if (!found) return null
    const operator = name === 'above_ea' ? ' − ' : ' × '
    return Object.entries(found.operands).map(([key, value]) => operandValue(key, value)).join(operator)
  }
  const validation = current ? validationLabels[current.validation.status] ?? { label: humanLabel(current.validation.status), tone: 'warning' as const } : null
  const missing = [record.approved_hours === null && 'hours', record.agreed_rate === null && 'agreed rate', (record.work_start_date === null || record.work_end_date === null) && 'work dates'].filter(Boolean) as string[]
  return <section id="case-calculations" className={`calculation-panel case-section${guided ? ' journey-calculation' : ''}`} aria-label="Above EA calculation" tabIndex={-1}>
    <div className="calculation-toolbar"><h2>Calculation</h2><div className="heading-actions"><button className="button subtle calculation-refresh" aria-label="Refresh calculations" disabled={lock || uncertain || review} onClick={calc.refresh}><Icon name="refresh" size={16} /><span>Refresh<span className="refresh-detail"> calculations</span></span></button><button className="button" disabled={calc.blocked} onClick={() => void calc.calculate()}><Icon name="calculator" size={17} />{busy ? 'Working…' : 'Calculate from saved case'}</button></div></div>
    {locked && <LockNote onUnlock={onUnlock} />}
    {error && <p className="case-feedback" role="alert">{error}</p>}
    {uncertain && <div className="case-feedback" role="alert"><p>Couldn't confirm whether the calculation was saved.</p><button className="button" disabled={lock} onClick={() => void calc.readLatest()}>Check latest</button></div>}
    {review && <div className="case-feedback"><p>Latest results shown. Check whether your last run was saved.</p><button className="button" disabled={lock} onClick={() => calc.setReview(false)}>Done</button></div>}
    {!results ? error ? <button className="button" disabled={lock} onClick={calc.refresh}>Retry calculations</button> : <p role="status" className="loading-line"><span className="mini-spinner" />Loading calculations…</p> : <div className="calculation-layout">
      <div className="calculation-main">
      {!current ? <div className="surface empty-calculation"><span className="empty-icon"><Icon name="calculator" size={28} /></span><h3>No calculation yet</h3>
        {missing.length ? <><p>Add the {missing.length > 1 ? `${missing.slice(0, -1).join(', ')} and ${missing.at(-1)}` : missing[0]} to calculate.</p><button className="button" onClick={onEdit} disabled={lock}>Complete case details<Icon name="arrow" size={16} /></button></> : <p>Calculate to save the first result.</p>}</div>
      : <article className="calculation-result surface" aria-label="Saved calculation result">
        <div className="result-title"><div><h3>Payment breakdown</h3><p className="result-meta">Calculated {formatDateTimeSeconds(current.calculated_at)}{results.length > 1 ? ` · result ${current.calculation_version} of ${results.length}` : ''}</p></div>
          {validation && <span className={`badge ${validation.tone}`}><Icon name={validation.tone === 'success' ? 'check' : 'warning'} size={13} />{validation.label}</span>}</div>
        {(inputsChanged(current.inputs, record) || draftInputs && inputsChanged(current.inputs, draftInputs)) && <p className="case-feedback result-stale"><Icon name="history" size={16} /><span><strong>Inputs changed — recalculate</strong>. Save or cancel edits, then calculate from saved inputs. This result retains its recorded inputs and rule.</span></p>}
        {current.validation.issues.length > 0 && <div className="case-feedback result-issues"><h3>Review before using this result</h3><ul className="calculation-issues">{current.validation.issues.map(issue => <li key={`${issue.code}:${issue.field}`}>{issue.message}{issue.field ? ` (${labels[issue.field] ?? humanLabel(issue.field)})` : ''}</li>)}</ul></div>}
        <dl className="calculation-amounts">
          <div><dt>Agreed amount</dt><dd>{moneyText(current.amounts.agreed_amount)}</dd>{derivation('agreed_amount') && <span>{derivation('agreed_amount')}</span>}</div>
          <div><dt>Base EA</dt><dd>{moneyText(current.amounts.base_ea)}</dd>{derivation('base_ea') && <span>{derivation('base_ea')}</span>}</div>
          <div className="amount-featured"><dt>Above EA</dt><dd>{moneyText(current.amounts.above_ea)}</dd><span>Agreed amount − Base EA</span></div>
        </dl>
        <details className="audit-disclosure"><summary><Icon name="calculator" size={16} />How this was calculated</summary>
          <ol className="calculation-steps">{current.steps.map(item => <li key={item.name}>
            <span className="step-name">{labels[item.name] ?? humanLabel(item.name)}</span>
            <span className="step-expression">{Object.entries(item.operands).map(([key, value]) => operandValue(key, value)).join(item.name === 'above_ea' ? ' − ' : ' × ')}</span>
            <strong className="step-answer">{moneyText(item.rounded_result)}</strong>
            {!sameDecimal(item.unrounded_result, item.rounded_result) && <span className="step-rounding">Rounded from {moneyText(item.unrounded_result)}</span>}
          </li>)}</ol>
          <p className="calculation-rule-text">{roundingText(current.rounding)}</p>
          <details className="technical-record"><summary>Technical record</summary>
            <dl>
              <div><dt>Formula version</dt><dd>{current.formula.version}</dd></div>
              <div><dt>Formula</dt><dd>{current.formula.expression}</dd></div>
              {current.steps.map(item => <div key={item.name}><dt>{item.name}</dt><dd>{item.unrounded_result} → {item.rounded_result}</dd></div>)}
              <div><dt>Rounding mode</dt><dd>{current.rounding.mode} · scale {current.rounding.scale}</dd></div>
              <div><dt>Recorded by</dt><dd>{current.calculated_by_user_id}</dd></div>
              <div><dt>Recorded at</dt><dd>{current.calculated_at}</dd></div>
            </dl>
          </details>
        </details>
        <details className="audit-disclosure recorded-inputs"><summary><Icon name="file" size={16} />Recorded inputs and rule</summary>
          <dl className="technical-list">
            <div><dt>Hours<span className="sr-only">: </span></dt><dd>{current.inputs.approved_hours === null ? 'Not supplied' : `${current.inputs.approved_hours} hrs`}</dd></div>
            <div><dt>Agreed rate<span className="sr-only">: </span></dt><dd>{current.inputs.agreed_rate === null ? 'Not supplied' : `${rateText(current.inputs.agreed_rate)}/hr`}</dd></div>
            <div><dt>Work period</dt><dd>{current.inputs.work_start_date ? formatDate(current.inputs.work_start_date) : 'Not supplied'} to {current.inputs.work_end_date ? formatDate(current.inputs.work_end_date) : 'Not supplied'}</dd></div>
            {current.rule ? <>
              <div><dt>EA rate</dt><dd>{rateText(current.rule.ea_rate)}/hr <span className="rule-name">{current.rule.version}</span></dd></div>
              <div><dt>Rule applies</dt><dd>{formatDate(current.rule.effective_from)} to {formatDate(current.rule.effective_to)}</dd></div>
              <div><dt>Rule status</dt><dd>{ruleStatus(current.rule.business_validation_status)}{current.rule.business_validation_status !== 'confirmed' && '. Not confirmed for business use.'}</dd></div>
            </> : <div><dt>EA rule</dt><dd>No single rule matched the work dates. See the issues above.</dd></div>}
          </dl>
        </details>
      </article>}
      </div>
      <aside className="calculation-sidebar surface padded" aria-label="Calculation basis">
        {(!guided || results.length > 1) && <section>{current ? <><label className="field"><span>Result</span><select aria-label="Calculation version" aria-describedby="selected-result-time" value={current.id} onChange={event => calc.setSelected(Number(event.target.value))}>{results.map((result, index) => <option key={result.id} value={result.id}>Result {result.calculation_version}{index === 0 ? ' (latest)' : ''}</option>)}</select></label><p id="selected-result-time" className="result-selected-time"><time dateTime={current.calculated_at}>{formatDateTimeSeconds(current.calculated_at)}</time></p></> : <p className="subtle">Saved results will appear here.</p>}</section>}
        <section><div className="sidebar-heading"><h3>Saved inputs</h3><button className="link" onClick={onEdit} disabled={lock}>Edit details</button></div><dl className="calculation-inputs"><div><dt>Hours</dt><dd>{record.approved_hours === null ? <span className="missing-value">Not supplied</span> : `${record.approved_hours} hrs`}</dd></div><div><dt>Agreed rate</dt><dd>{record.agreed_rate === null ? <span className="missing-value">Not supplied</span> : `${moneyText(record.agreed_rate)}/hr`}</dd></div><div><dt>Work period</dt><dd>{!record.work_start_date && !record.work_end_date ? <span className="missing-value">Not supplied</span> : <>{record.work_start_date ? formatDate(record.work_start_date) : 'Start not supplied'}<span className="date-range-end">to {record.work_end_date ? formatDate(record.work_end_date) : 'end not supplied'}</span></>}</dd></div></dl></section>
        <section className="rule-card"><div className="sidebar-heading"><h3>EA rule</h3>{current?.rule && <span className={`badge ${current.rule.business_validation_status === 'confirmed' ? 'success' : 'warning'}`}>{ruleStatus(current.rule.business_validation_status)}</span>}</div>{current?.rule ? <><p className="rule-rate"><strong>{rateText(current.rule.ea_rate)}/hr</strong><span className="rule-name">{current.rule.version}</span></p>{current.rule.business_validation_status !== 'confirmed' && <p className="rule-note">Not confirmed for business use.</p>}</> : <p className="subtle">Chosen from the work dates when you calculate.</p>}
          <details className="calculation-rules"><summary>All rule versions ({rules.length})</summary>{rules.length ? <ul>{rules.map(rule => <li key={rule.id}><strong>{rule.version}</strong><span>{rateText(rule.ea_rate)}/hr · {ruleStatus(rule.business_validation_status)}</span><small>{formatDate(rule.effective_from)} to {formatDate(rule.effective_to)}</small></li>)}</ul> : <p>No rule is available. A maintainer needs to configure one before an amount can be produced.</p>}</details>
        </section>
      </aside>
    </div>}
  </section>
}
