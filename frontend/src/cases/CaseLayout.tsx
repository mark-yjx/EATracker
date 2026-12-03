import { useEffect, useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'
import Icon from '../ui/Icon.tsx'

export type CaseLayout = 'wide' | 'medium' | 'narrow'

/** Two columns from 1200px of content width, one column below, a phone layout under 640px. */
export const layoutFor = (width: number): CaseLayout => width >= 1200 ? 'wide' : width >= 640 ? 'medium' : 'narrow'

/** Inside the app shell the breakpoints follow the whole app: side panel from 1100px, summary strip from 700px. */
export const appLayoutFor = (width: number): CaseLayout => width >= 1100 ? 'wide' : width >= 700 ? 'medium' : 'narrow'

/** The layout follows the page's own width, so a docked guide panel also changes it. */
export function useCaseLayout(ref: RefObject<HTMLElement | null>): CaseLayout {
  const [layout, setLayout] = useState<CaseLayout>(() => layoutFor(typeof window === 'undefined' ? 1280 : window.innerWidth))
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const app = element.closest<HTMLElement>('.rd-app')
    const target = app ?? element
    const measure = (width: number) => app ? appLayoutFor(width) : layoutFor(width)
    setLayout(measure(target.getBoundingClientRect().width || window.innerWidth))
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => setLayout(measure(entry.contentRect.width)))
    observer.observe(target)
    return () => observer.disconnect()
  }, [ref])
  return layout
}

/** Copies a reference the user may need to quote elsewhere, and says so. */
export function CopyValue({ value, label, text }: { value: string; label: string; text?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 1800)
    return () => clearTimeout(timer)
  }, [state])
  const copy = () => {
    const clipboard = navigator.clipboard
    if (!clipboard) { setState('failed'); return }
    clipboard.writeText(value).then(() => setState('copied'), () => setState('failed'))
  }
  return <button type="button" className={`copy-button is-${state}`} onClick={copy} aria-label={`Copy ${label}`}>
    {text && <span className="copy-text">{text}</span>}<Icon name={state === 'copied' ? 'check' : 'copy'} size={14} />
    <span className="copy-feedback" role="status">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy' : ''}</span>
  </button>
}
