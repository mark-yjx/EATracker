import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import Icon from './Icon.tsx'
import AnimatedCheck from './AnimatedCheck.tsx'
import './toast-motion.css'

// Short confirmations that leave on their own. Errors and uncertain results stay inline where they happened;
// they never go through here.
export type Toast = { message: string; variant?: 'reconciled'; action?: { label: string; run: () => void } }
type Item = Toast & { id: number }

const ToastContext = createContext<(toast: Toast) => void>(() => {})
export const useToast = () => useContext(ToastContext)

const LIFETIME = 5000

function ToastItem({ item, onDone }: { item: Item; onDone: (id: number) => void }) {
  const [paused, setPaused] = useState(false)
  const [leaving, setLeaving] = useState(false)
  useEffect(() => {
    if (paused || leaving) return
    const timer = setTimeout(() => setLeaving(true), item.action ? LIFETIME + 7000 : item.variant === 'reconciled' ? 7000 : LIFETIME)
    return () => clearTimeout(timer)
  }, [paused, leaving, item])
  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => onDone(item.id), 180)
    return () => clearTimeout(timer)
  }, [leaving, item.id, onDone])
  return <div className={`toast${item.variant === 'reconciled' ? ' toast-reconciled' : ''}${leaving ? ' is-leaving' : ''}`} role="status" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
    {item.variant === 'reconciled' ? <AnimatedCheck size={54} animate /> : <Icon name="check" size={16} />}
    <span className="toast-message">{item.variant === 'reconciled' && <strong>Reconciled</strong>}{item.message}</span>
    {item.action && <button type="button" className="toast-action" onClick={() => { item.action!.run(); onDone(item.id) }}>{item.action.label}</button>}
    <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => setLeaving(true)}><Icon name="close" size={14} /></button>
  </div>
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Item[]>([])
  const next = useRef(0)
  const show = useCallback((toast: Toast) => setItems(previous => [...previous.slice(-2), { ...toast, id: ++next.current }]), [])
  const done = useCallback((id: number) => setItems(previous => previous.filter(item => item.id !== id)), [])
  return <ToastContext.Provider value={show}>
    {children}
    <div className="toast-region" aria-live="polite">{items.map(item => <ToastItem key={item.id} item={item} onDone={done} />)}</div>
  </ToastContext.Provider>
}
