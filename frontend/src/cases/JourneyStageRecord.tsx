import type { CaseRecord } from '../api/caseDetails.ts'
import type { Calculation } from '../api/calculations.ts'
import { formatDate } from '../dateTime.ts'
import CaseHistory from './CaseHistory.tsx'
import { displayValue } from './details.ts'
import { journeyStageLabels } from './journey.ts'

export type JourneyStage = typeof journeyStageLabels[number]['stage']

/** Read the saved record without mounting another editor or replacing the current form's draft. */
export default function JourneyStageRecord({ record, stage, calculation, aboveEa, payrollCycle, message, onOpen }: {
  record: CaseRecord; stage: JourneyStage; calculation: Calculation | null | undefined
  aboveEa: string | null; payrollCycle: string; message: (error: unknown) => string
  onOpen: (section: 'details' | 'calculation' | 'payroll' | 'payment' | 'history') => void
}) {
  const index = journeyStageLabels.findIndex(item => item.stage === stage)
  const currentIndex = journeyStageLabels.findIndex(item => item.stage === record.stage)
  if (index < 0 || index > currentIndex) return null
  return <div className="journey-stage-record">
    {stage === 'Requested' && <>
      <dl className="journey-record-facts">
        <div><dt>Subject</dt><dd>{record.subject}</dd></div>
        <div><dt>Description</dt><dd>{displayValue(record.description)}</dd></div>
        <div><dt>Hours</dt><dd>{record.approved_hours === null ? 'Not supplied' : `${record.approved_hours} hrs`}</dd></div>
        <div><dt>Rate</dt><dd>{record.agreed_rate === null ? 'Not supplied' : `$${record.agreed_rate}/hr`}</dd></div>
        <div><dt>Start date</dt><dd>{record.work_start_date ? formatDate(record.work_start_date) : 'Not supplied'}</dd></div>
        <div><dt>End date</dt><dd>{record.work_end_date ? formatDate(record.work_end_date) : 'Not supplied'}</dd></div>
        <div><dt>Business reference</dt><dd>{displayValue(record.business_reference)}</dd></div>
        <div><dt>PS code</dt><dd>{displayValue(record.ps_code)}</dd></div>
        <div><dt>Chartfield</dt><dd>{displayValue(record.chartfield)}</dd></div>
        <div><dt>Expected Above EA</dt><dd>{aboveEa ?? (calculation === undefined ? 'Checking…' : 'Not calculated')}</dd></div>
      </dl>
      <div className="journey-record-links"><button type="button" className="button" onClick={() => onOpen('details')}>Open request details</button><button type="button" className="button" onClick={() => onOpen('calculation')}>Review calculation</button></div>
    </>}
    {stage === 'Approved' && <><dl className="journey-record-facts"><div><dt>Selected payroll cycle</dt><dd>{payrollCycle}</dd></div></dl><div className="journey-record-links"><button type="button" className="button" onClick={() => onOpen('payroll')}>Review payroll cycle</button></div></>}
    {['Payroll Processing', 'Paid', 'Reconciled'].includes(stage) && <div className="journey-record-links"><button type="button" className="button" onClick={() => onOpen('payment')}>Review payment &amp; evidence</button></div>}
    <CaseHistory id={record.id} version={record.version} message={message} stage={stage} />
    <div className="journey-record-links"><button type="button" className="link" onClick={() => onOpen('history')}>View full Case history</button></div>
  </div>
}
