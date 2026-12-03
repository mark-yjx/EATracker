import { usePageTitle } from '../pageTitle.ts'
import PayrollCalendar from './PayrollCalendar.tsx'
import { useReviewScope } from '../reconciliation/useReconciliation.ts'
export default function PayrollPage() {
  usePageTitle('Payroll calendar')
  const scope = useReviewScope()
  return <PayrollCalendar key={scope} onChange={() => undefined} />
}
