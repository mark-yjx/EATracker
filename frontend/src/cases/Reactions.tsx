import { useEffect, useRef, useState } from 'react'
import { REACTIONS, type CaseComment, type ReactionKey } from '../api/comments.ts'
import Icon from '../ui/Icon.tsx'

/** GitHub-style reactions: counts under the comment, and a picker to give or take one back. */
export default function Reactions({ comment, busy, onToggle }: {
  comment: CaseComment; busy: boolean; onToggle: (reaction: ReactionKey, on: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: MouseEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); wrap.current?.querySelector<HTMLButtonElement>('.reaction-add')?.focus() } }
    document.addEventListener('mousedown', outside); document.addEventListener('keydown', escape)
    wrap.current?.querySelector<HTMLButtonElement>('.reaction-picker button')?.focus()
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  if (!comment.reactions) return null
  const given = new Map(comment.reactions.map(item => [item.reaction, item]))
  return <div className="reactions" ref={wrap}>
    {REACTIONS.filter(item => given.has(item.key)).map(item => {
      const state = given.get(item.key)!
      return <button key={item.key} type="button" className={`reaction-pill ${state.reacted ? 'is-mine' : ''}`} aria-pressed={state.reacted} disabled={busy}
        aria-label={`${item.label}: ${state.count}${state.reacted ? ', including you' : ''}`} title={state.reacted ? `Remove your ${item.label.toLowerCase()}` : `Add ${item.label.toLowerCase()}`}
        onClick={() => onToggle(item.key, !state.reacted)}><span aria-hidden="true">{item.emoji}</span><span className="reaction-count">{state.count}</span></button>
    })}
    <span className="reaction-add-wrap">
      <button type="button" className="reaction-add" aria-label="Add reaction" aria-expanded={open} disabled={busy} onClick={() => setOpen(value => !value)}><Icon name="smile" size={16} /></button>
      {open && <span className="reaction-picker" role="group" aria-label="Pick a reaction">
        {REACTIONS.map(item => <button key={item.key} type="button" aria-label={item.label} title={item.label} aria-pressed={!!given.get(item.key)?.reacted}
          className={given.get(item.key)?.reacted ? 'is-mine' : ''} onClick={() => { setOpen(false); onToggle(item.key, !given.get(item.key)?.reacted) }}>{item.emoji}</button>)}
      </span>}
    </span>
  </div>
}
