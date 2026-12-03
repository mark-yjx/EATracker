import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon.tsx'
import './help-popover.css'

/** Click/keyboard help, with no hover requirement or interruption of the task. */
export default function HelpPopover({ title, triggerLabel = title, children }: { title: string; triggerLabel?: string; children: ReactNode }) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ top: 12, left: 12 })
  const close = (restoreFocus = false) => { setOpen(false); if (restoreFocus) trigger.current?.focus() }
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      if (!trigger.current || !panel.current) return
      const anchor = trigger.current.getBoundingClientRect()
      const bounds = panel.current.getBoundingClientRect()
      const left = Math.max(12, Math.min(anchor.left, window.innerWidth - bounds.width - 12))
      const below = anchor.bottom + 8
      const top = Math.max(12, Math.min(window.innerHeight - bounds.height - 12, below + bounds.height <= window.innerHeight - 12 ? below : anchor.top - bounds.height - 8))
      setPosition({ top, left })
    }
    place()
    panel.current?.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open])
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); close(true) } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  return <>
    <button ref={trigger} type="button" className="metric-help-button" aria-label={triggerLabel} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}><Icon name="help" size={18} /></button>
    {open && createPortal(<div ref={panel} id={id} className="help-popover" role="dialog" aria-labelledby={`${id}-title`} tabIndex={-1} style={position}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true) } }}>
      <header><h2 id={`${id}-title`}>{title}</h2><button type="button" className="help-popover-close" aria-label="Close help" onClick={() => close(true)}><Icon name="close" size={16} /></button></header>
      <div className="help-popover-content">{children}</div>
    </div>, trigger.current?.closest('dialog[open]') ?? document.body)}
  </>
}
