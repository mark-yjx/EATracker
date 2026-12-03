import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import './scroll-text.css'

/**
 * One line of text that ends in "…" when it does not fit and scrolls into view on hover or
 * keyboard focus. With reduced motion it stays truncated; the full text is in the tooltip.
 */
export default function ScrollText({ children, title, className = '' }: { children: ReactNode; title: string; className?: string }) {
  const box = useRef<HTMLSpanElement>(null)
  const [shift, setShift] = useState(0)
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const measure = () => setShift(Math.max(0, element.scrollWidth - element.clientWidth))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [children])
  const style = shift ? { '--scroll-shift': `-${shift + 4}px`, '--scroll-time': `${Math.min(4.5, Math.max(1.6, shift / 28)).toFixed(1)}s` } as CSSProperties : undefined
  return <span ref={box} className={`scroll-text${shift ? ' is-overflowing' : ''}${className ? ` ${className}` : ''}`} title={shift ? title : undefined} style={style}><span>{children}</span></span>
}
