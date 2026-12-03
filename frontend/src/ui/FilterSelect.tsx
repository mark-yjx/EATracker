import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon.tsx'
import './filter-select.css'

export type FilterOption = { value: string; label: string; description?: string }

/** A searchable, keyboard-operated filter with a menu bounded by the viewport. */
export default function FilterSelect({ label, caption = label, value, options, onChange, className = '', disabled = false }: {
  label: string; caption?: string; value: string; options: FilterOption[]; onChange: (value: string) => void; className?: string; disabled?: boolean
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const typing = useRef({ text: '', at: 0 })
  const [open, setOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [position, setPosition] = useState({ left: 0, top: 0, width: 240, maxHeight: 320, above: false })
  const searchable = options.length > 8
  const filtered = options.filter(option => `${option.label} ${option.description ?? ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const selected = options.find(option => option.value === value)
  const activeIndex = Math.max(0, Math.min(active, filtered.length - 1))
  const optionId = (index: number) => `${id}-option-${index}`

  function show(fromEnd = false) {
    if (disabled || trigger.current?.matches(':disabled')) return
    if (closeTimer.current) clearTimeout(closeTimer.current)
    setLeaving(false); setQuery('')
    const chosen = options.findIndex(option => option.value === value)
    setActive(chosen >= 0 ? chosen : fromEnd ? options.length - 1 : 0)
    setOpen(true)
  }
  function close(restoreFocus = false) {
    if (restoreFocus) trigger.current?.focus({ preventScroll: true })
    setLeaving(true)
    if (closeTimer.current) clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => { setOpen(false); setLeaving(false) }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 130)
  }
  function choose(option: FilterOption) {
    if (disabled || trigger.current?.matches(':disabled')) return
    close(true)
    onChange(option.value)
  }
  useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current) }, [])
  useEffect(() => {
    if (!disabled) return
    if (closeTimer.current) clearTimeout(closeTimer.current)
    setOpen(false); setLeaving(false)
  }, [disabled])
  useLayoutEffect(() => {
    if (!open || leaving) return
    const place = () => {
      if (!trigger.current) return
      const bounds = trigger.current.getBoundingClientRect()
      const viewport = window.visualViewport
      const viewportTop = viewport?.offsetTop ?? 0, viewportLeft = viewport?.offsetLeft ?? 0
      const viewportWidth = viewport?.width ?? window.innerWidth, viewportHeight = viewport?.height ?? window.innerHeight
      const availableBelow = viewportTop + viewportHeight - bounds.bottom - 16
      const availableAbove = bounds.top - viewportTop - 16
      const above = availableBelow < 220 && availableAbove > availableBelow
      const maxHeight = Math.min(360, Math.max(100, above ? availableAbove : availableBelow))
      const width = Math.min(Math.max(bounds.width, 256), viewportWidth - 24)
      setPosition({ left: Math.max(viewportLeft + 12, Math.min(bounds.left, viewportLeft + viewportWidth - width - 12)), top: above ? bounds.top - 7 : bounds.bottom + 7, width, maxHeight, above })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.visualViewport?.addEventListener('resize', place)
    window.visualViewport?.addEventListener('scroll', place)
    return () => {
      window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true)
      window.visualViewport?.removeEventListener('resize', place); window.visualViewport?.removeEventListener('scroll', place)
    }
  }, [open, leaving])
  useLayoutEffect(() => {
    if (open && !leaving) (searchable ? search.current : list.current)?.focus({ preventScroll: true })
  }, [open, leaving, searchable])
  useLayoutEffect(() => {
    if (!open || leaving) return
    const option = document.getElementById(optionId(activeIndex)), viewport = list.current
    if (!option || !viewport) return
    // Scroll only the option list; opening a filter must not move the report.
    const bounds = viewport.getBoundingClientRect(), item = option.getBoundingClientRect()
    if (item.top < bounds.top) viewport.scrollTop += item.top - bounds.top
    else if (item.bottom > bounds.bottom) viewport.scrollTop += item.bottom - bounds.bottom
  }, [open, leaving, activeIndex, query, position.top, position.maxHeight])
  useEffect(() => {
    if (!open || leaving) return
    const outside = (event: Event) => {
      const target = event.target as Node
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) close()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('focusin', outside) }
  }, [open, leaving])

  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return }
    if (event.key === 'Tab') { close(true); return }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + filtered.length) % Math.max(1, filtered.length))
    } else if ((event.key === 'Home' || event.key === 'End') && event.target !== search.current) {
      event.preventDefault(); setActive(event.key === 'Home' ? 0 : Math.max(0, filtered.length - 1))
    } else if (event.key === 'Enter' || event.key === ' ' && event.target !== search.current) {
      event.preventDefault(); if (filtered[activeIndex]) choose(filtered[activeIndex])
    } else if (!searchable && event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      const now = Date.now()
      typing.current = { text: now - typing.current.at < 700 ? typing.current.text + event.key : event.key, at: now }
      const index = filtered.findIndex(option => option.label.toLocaleLowerCase().startsWith(typing.current.text.toLocaleLowerCase()))
      if (index >= 0) setActive(index)
    }
  }

  return <div className={`filter-select ${className}`}>
    <button ref={trigger} type="button" className="filter-select-trigger" disabled={disabled} aria-label={`${label}: ${selected?.label ?? value}`} aria-haspopup={searchable ? 'dialog' : 'listbox'} aria-expanded={open && !leaving} aria-controls={open ? `${id}-${searchable ? 'menu' : 'list'}` : undefined}
      onClick={() => open && !leaving ? close(true) : show()} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); show(event.key === 'ArrowUp') }
      }}>
      <span><small>{caption}</small><strong>{selected?.label ?? (value || 'Choose an option')}</strong></span><Icon name="chevron" size={17} />
    </button>
    {open && createPortal(<div ref={panel} id={`${id}-menu`} className={`filter-select-menu${leaving ? ' is-leaving' : ''}${position.above ? ' is-above' : ''}`} role={searchable ? 'dialog' : undefined} aria-label={searchable ? `${label} options` : undefined} aria-hidden={leaving || undefined}
      style={{ left: position.left, top: position.top, width: position.width, maxHeight: position.maxHeight }} onKeyDown={navigate}>
      {searchable && <div className="filter-select-search"><Icon name="search" size={16} /><input ref={search} type="search" placeholder="Search options…" aria-label={`Search ${label.toLowerCase()}`} role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={filtered.length ? optionId(activeIndex) : undefined} value={query} onChange={event => { setQuery(event.target.value); setActive(0) }} /></div>}
      <ul ref={list} id={`${id}-list`} role="listbox" aria-label={label} tabIndex={searchable ? -1 : 0} aria-activedescendant={!searchable && filtered.length ? optionId(activeIndex) : undefined}>
        {filtered.map((option, index) => <li key={option.value} id={optionId(index)} role="option" aria-label={option.label} aria-describedby={option.description ? `${optionId(index)}-description` : undefined} aria-selected={option.value === value} className={index === activeIndex ? 'is-active' : undefined}
          onPointerMove={event => { if (event.pointerType === 'mouse') setActive(index) }} onMouseDown={event => event.preventDefault()} onClick={() => choose(option)}>
          <span><strong>{option.label}</strong>{option.description && <small id={`${optionId(index)}-description`}>{option.description}</small>}</span>{option.value === value && <Icon name="check" size={17} />}
        </li>)}
      </ul>
      {!filtered.length && <p className="filter-select-empty" role="status">No matching options</p>}
    </div>, trigger.current?.closest('dialog') ?? document.body)}
  </div>
}
