import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

/** Hoverable, dismissible and persistent while pointer or focus is inside. */
export default function PaymentHelp({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  const root = useRef<HTMLSpanElement>(null)
  const hovered = useRef(false)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setOpen(false) } }
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false) }
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', outside)
    return () => { document.removeEventListener('keydown', escape); document.removeEventListener('pointerdown', outside) }
  }, [open])
  return <span ref={root} className="payment-help" onMouseEnter={() => { hovered.current = true; setOpen(true) }} onMouseLeave={() => { hovered.current = false; if (!root.current?.contains(document.activeElement)) setOpen(false) }} onFocus={() => setOpen(true)} onBlur={event => { if (!hovered.current && !event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}>
    <button type="button" className="button" aria-label={title} aria-expanded={open} aria-describedby={open ? id : undefined} onClick={() => setOpen(true)}>?</button>
    {open && <span id={id} role="tooltip" className="payment-help-content">{children}</span>}
  </span>
}
