import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon.tsx'
import './responsive-dialog.css'

/** A bounded, scrollable dialog. Native modality keeps background controls inert. */
export default function ResponsiveDialog({ open, title, children, onClose, footer, wide = false, returnFocus }: {
  open: boolean; title: string; children: ReactNode; onClose: () => void
  footer?: ReactNode; wide?: boolean; returnFocus?: HTMLElement | null
}) {
  const panel = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useLayoutEffect(() => {
    if (!open || !panel.current) return
    const dialog = panel.current
    const trigger = returnFocus ?? document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    dialog.showModal()
    document.body.style.overflow = 'hidden'
    return () => {
      dialog.close()
      document.body.style.overflow = overflow
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [open, returnFocus])
  useLayoutEffect(() => {
    // Switching from the action list to a form removes the clicked action.
    if (open) panel.current?.querySelector<HTMLButtonElement>('.responsive-dialog-header button')?.focus({ preventScroll: true })
  }, [open, title])

  return createPortal(<dialog ref={panel} className={`responsive-dialog${wide ? ' is-wide' : ''}`} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose() }}
    onKeyDown={event => {
      if (event.key === 'Escape' || event.key === 'Tab') event.stopPropagation()
      if (event.key !== 'Tab') return
      const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"],[contenteditable="true"]')].filter(node => node.getClientRects().length > 0)
      const first = controls[0], last = controls.at(-1)
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
    }}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const bounds = event.currentTarget.getBoundingClientRect()
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose()
    }}>
    <header className="responsive-dialog-header"><h2 id={titleId}>{title}</h2><button className="button icon-only" type="button" aria-label={`Close ${title}`} onClick={onClose}><Icon name="close" size={20} /></button></header>
    <div className="responsive-dialog-body">{children}</div>
    {footer && <footer className="responsive-dialog-footer">{footer}</footer>}
  </dialog>, document.body)
}
