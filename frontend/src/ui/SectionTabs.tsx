import { useEffect, useState, type ReactNode } from 'react'

/** Automatic-activation tabs for already-loaded sections. Panels stay owned by the caller. */
export default function SectionTabs<T extends string>({ id, label, items, value, onChange, className, orientation = 'horizontal', sharedPanelId }: {
  id: string
  label: string
  items: readonly { value: T; label: ReactNode }[]
  value: T
  onChange: (value: T) => void
  className?: string
  orientation?: 'horizontal' | 'vertical' | 'responsive'
  sharedPanelId?: string
}) {
  const [narrow, setNarrow] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 700px)').matches)
  useEffect(() => {
    if (orientation !== 'responsive' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(max-width: 700px)')
    const update = () => setNarrow(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [orientation])
  const direction = orientation === 'responsive' ? narrow ? 'horizontal' : 'vertical' : orientation
  return <div className={className} role="tablist" aria-label={label} aria-orientation={direction}>
    {items.map((item, index) => <button key={item.value} type="button" role="tab" id={`${id}-tab-${item.value}`}
      aria-selected={value === item.value} aria-controls={sharedPanelId ?? `${id}-panel-${item.value}`} tabIndex={value === item.value ? 0 : -1}
      onClick={() => onChange(item.value)} onKeyDown={event => {
        const previous = direction === 'vertical' ? 'ArrowUp' : 'ArrowLeft'
        const next = direction === 'vertical' ? 'ArrowDown' : 'ArrowRight'
        const target = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === previous ? (index - 1 + items.length) % items.length : event.key === next ? (index + 1) % items.length : -1
        if (target < 0 || event.altKey || event.ctrlKey || event.metaKey) return
        event.preventDefault()
        onChange(items[target].value)
        document.getElementById(`${id}-tab-${items[target].value}`)?.focus()
      }}>{item.label}</button>)}
  </div>
}
