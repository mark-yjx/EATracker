import type { InputHTMLAttributes } from 'react'
import { australianDateInput, parseAustralianDate } from '../dateTime.ts'

export default function AustralianDateInput({ value, onChange, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & { value: string; onChange: (value: string) => void }) {
  return <input {...props} type="text" inputMode="numeric" placeholder="DD/MM/YYYY" maxLength={10} value={australianDateInput(value)} onChange={event => {
    const text = event.target.value
    try { onChange(parseAustralianDate(text)) } catch { onChange(text) }
  }} />
}
