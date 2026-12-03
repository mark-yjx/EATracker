import type { ReactNode } from 'react'
import HelpPopover from './HelpPopover.tsx'
import './field-label.css'

/** The help button is a sibling of the label so opening help never activates its input. */
export default function FieldLabel({ label, htmlFor, required, help }: {
  label: string; htmlFor?: string; required?: boolean; help?: ReactNode
}) {
  const text = <>{label}{required && <span className="required"> *</span>}</>
  return <div className="field-label">
    {htmlFor ? <label className="field-label-text" htmlFor={htmlFor}>{text}</label> : <span className="field-label-text">{text}</span>}
    {help && <HelpPopover title={label} triggerLabel={`About ${label}`}>{typeof help === 'string' ? <p>{help}</p> : help}</HelpPopover>}
  </div>
}
