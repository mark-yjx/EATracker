import { deadlineInstant, timeZoneLabel } from '../dateTime.ts'
import './time-input-zone-hint.css'

/** One description per form; inputs use the same captured zone for conversion. */
export default function TimeInputZoneHint({ id, value = '', zone }: { id: string; value?: string; zone: string }) {
  let label: string
  try {
    // The selected date may have a different DST offset from today's footer.
    label = timeZoneLabel(value ? deadlineInstant(value, zone) : new Date(), zone)
  } catch {
    // A gap or repeated hour has no single instant. Keep the zone visible and
    // let the form report the converter's specific validation error on submit.
    label = `${zone} · check the selected local time`
  }
  return <p id={id} className="time-input-zone-hint" title={zone}>Enter time in {label}</p>
}
