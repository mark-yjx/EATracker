import { contractPreview } from './contractPreview.ts'
import { moneyText } from '../api/calculations.ts'
import HelpPopover from '../ui/HelpPopover.tsx'

export default function DraftContractAmount({ hours, rate, editing }: { hours: string; rate: string; editing: boolean }) {
  const preview = contractPreview(hours, rate)
  return <section className="draft-contract" aria-label="Draft contract amount">
    <h4>Draft contract amount <span>= Hours × Agreed Rate</span></h4>
    <div className="draft-contract-result">
      <output aria-live="polite" aria-atomic="true">{preview.amount === null ? 'Unavailable' : moneyText(preview.amount)}</output>
      <HelpPopover title={preview.amount === null ? 'Why is the amount unavailable?' : 'About this draft amount'}>
        {Object.values(preview.errors).filter(Boolean).map(message => <p key={message}>{message}</p>)}
        <p>{editing ? 'Unsaved preview only.' : 'Preview from saved inputs.'} Base EA and Above EA update after saving and running a calculation.</p>
      </HelpPopover>
    </div>
    {(['approved_hours', 'agreed_rate'] as const).map(field => <span className="sr-only" id={`preview-${field}`} key={field}>{preview.errors[field]}</span>)}
  </section>
}
