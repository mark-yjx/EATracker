import { useEffect, useRef, useState, type FormEvent } from 'react'
import { addComment, editComment, listComments, listCommentVersions, setReaction, withdrawComment, type CaseComment, type CommentPage, type CommentVersion, type ReactionKey } from '../api/comments.ts'
import Reactions from './Reactions.tsx'
import { ApiError, formFieldErrors, NetworkError } from '../api/http.ts'
import { useOptionalAuth } from '../auth/AuthContext.tsx'
import Icon from '../ui/Icon.tsx'
import { formatDateTimeSeconds, formatDay, formatTimeSeconds } from '../ui/display.tsx'
import { useUnsavedChanges } from '../ui/useDialogFocus.ts'
import { clearCommentDraft, loadCommentDraft, saveCommentDraft, type CommentDraft } from './commentDrafts.ts'
import { listEvidence } from '../api/evidence.ts'
import CommentEditor, { type AttachmentSupport } from './CommentEditor.tsx'
import Markdown from './Markdown.tsx'
import './comments.css'

const PAGE_SIZE = 25
const MAX_LENGTH = 4000
const empty = (userId: string, caseId: number): CommentDraft => ({
  userId, caseId, body: '', replacesCommentId: null, editCommentId: null, editVersion: null, editBody: '',
})
const validBody = (body: string) => body.trim().length > 0 && body.trim().length <= MAX_LENGTH
const isUncertain = (error: unknown) => error instanceof NetworkError || error instanceof ApiError && error.status >= 500
const initials = (name: string) => name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase()
/** "Today at 14:03:09", with the full date and time on hover. */
const when = (value: string) => { const day = formatDay(value), time = formatTimeSeconds(value); return time ? `${day} at ${time}` : day }
/** Where a write error belongs: under the composer, or on the comment that was being changed. */
type Scope = 'compose' | number

export default function CommentsPanel({ id, userId, active, message, readOnly = false }: {
  id: number; userId: string; active: boolean; message: (error: unknown) => string; readOnly?: boolean
}) {
  const [draft, setDraft] = useState<CommentDraft>(() => readOnly ? empty(userId, id) : loadCommentDraft(userId, id) ?? empty(userId, id))
  const [page, setPage] = useState<CommentPage | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [scope, setScope] = useState<Scope>('compose')
  const [fieldError, setFieldError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [uncertain, setUncertain] = useState(() => !readOnly && !!loadCommentDraft(userId, id))
  const [review, setReview] = useState(false)
  const [conflict, setConflict] = useState<CaseComment | null>(null)
  const [confirmWithdraw, setConfirmWithdraw] = useState<number | null>(null)
  const [openVersions, setOpenVersions] = useState<number | null>(null)
  const [versions, setVersions] = useState<Record<number, CommentVersion[]>>({})
  const [versionError, setVersionError] = useState('')
  const [olderBusy, setOlderBusy] = useState(false)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const [attachments, setAttachments] = useState<AttachmentSupport>('checking')
  const [uploading, setUploading] = useState(0)
  // Comments share the Case's private, immutable evidence store and access rules.
  useEffect(() => {
    if (readOnly || !active || attachments !== 'checking') return
    const controller = new AbortController()
    listEvidence(id, controller.signal).then(() => setAttachments('available'), () => { if (!controller.signal.aborted) setAttachments('unavailable') })
    return () => controller.abort()
  }, [active, attachments, id, readOnly])
  const me = useOptionalAuth()?.identity?.user.display_name ?? 'You'
  // Comments that arrive after the first load are new; they enter with a short, one-off highlight.
  const seen = useRef<Set<number> | null>(null)
  const fresh = new Set(seen.current && page ? page.items.filter(item => !seen.current!.has(item.id)).map(item => item.id) : [])
  useEffect(() => { if (page) seen.current = new Set(page.items.map(item => item.id)) }, [page])
  useUnsavedChanges(!!draft.body.trim() || draft.editCommentId !== null)

  useEffect(() => {
    if (readOnly) return
    if (draft.body || draft.replacesCommentId !== null || draft.editCommentId !== null) saveCommentDraft(draft)
    else clearCommentDraft(userId, id)
  }, [draft, id, userId, readOnly])

  async function refresh(signal?: AbortSignal) {
    setLoading(true); setLoadError('')
    try {
      let result = await listComments(id, PAGE_SIZE, 0, signal)
      if (result.total > PAGE_SIZE) result = await listComments(id, PAGE_SIZE, result.total - PAGE_SIZE, signal)
      if (!signal?.aborted) {
        setPage(result); setError(''); setUncertain(false)
        if (uncertain) {
          setReview(true)
          setNotice('Latest comments loaded. Check whether your comment appears before posting again.')
        }
      }
    } catch (cause) {
      if (!signal?.aborted) setLoadError(message(cause))
    } finally { if (!signal?.aborted) setLoading(false) }
  }
  useEffect(() => {
    if (!active || page !== null) return
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => controller.abort()
    // Refreshing after a write is deliberate; switching away and back keeps loaded comments and drafts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, id])

  const update = (change: Partial<CommentDraft>) => setDraft(previous => ({ ...previous, ...change }))
  const replaceItem = (comment: CaseComment) => setPage(previous => previous ? {
    ...previous, items: previous.items.map(item => item.id === comment.id ? comment : item),
  } : previous)
  const writeError = (cause: unknown) => {
    setError(message(cause))
    if (isUncertain(cause)) setUncertain(true)
    if (cause instanceof ApiError) setFieldError(formFieldErrors(cause).body ?? '')
  }
  const clearAction = () => { setError(''); setFieldError(''); setNotice(''); setConflict(null) }

  async function post(event: FormEvent) {
    event.preventDefault()
    if (busy || uncertain || review) return
    clearAction(); setScope('compose')
    if (!validBody(draft.body)) { setFieldError(`Write a comment of 1 to ${MAX_LENGTH} characters.`); return }
    setBusy(true)
    try {
      const comment = await addComment(id, draft.body.trim(), draft.replacesCommentId ?? undefined)
      setPage(previous => previous ? {
        ...previous,
        total: previous.total + 1,
        items: [...previous.items.map(item => item.id === draft.replacesCommentId
          ? { ...item, replaced_by_comment_id: comment.id } : item), comment],
      } : previous)
      if (page === null) void refresh()
      update({ body: '', replacesCommentId: null })
      setNotice(draft.replacesCommentId === null ? 'Comment added.' : 'Replacement comment added.')
      setUncertain(false)
    } catch (cause) { writeError(cause) }
    finally { setBusy(false) }
  }

  function startEdit(comment: CaseComment) {
    clearAction(); setConfirmWithdraw(null)
    update({ editCommentId: comment.id, editVersion: comment.version, editBody: comment.body ?? '' })
    requestAnimationFrame(() => document.getElementById(`comment-edit-${comment.id}`)?.focus())
  }
  async function saveEdit(event: FormEvent, comment: CaseComment) {
    event.preventDefault()
    if (busy || uncertain || conflict || draft.editCommentId !== comment.id || draft.editVersion === null) return
    clearAction(); setScope(comment.id)
    if (!validBody(draft.editBody)) { setFieldError(`Write a comment of 1 to ${MAX_LENGTH} characters.`); return }
    if (draft.editBody.trim() === comment.body) { setFieldError('Change the text before saving.'); return }
    setBusy(true)
    try {
      const updated = await editComment(id, comment.id, draft.editVersion, draft.editBody.trim())
      replaceItem(updated)
      update({ editCommentId: null, editVersion: null, editBody: '' })
      setVersions(previous => { const next = { ...previous }; delete next[comment.id]; return next })
      setOpenVersions(null)
      setNotice('Comment corrected. The earlier text stays in its edit history.')
    } catch (cause) {
      writeError(cause)
      if (cause instanceof ApiError && cause.code === 'COMMENT_VERSION_CONFLICT') {
        const current = cause.extra.current as CaseComment | undefined
        if (current?.id === comment.id) setConflict(current)
      }
    } finally { setBusy(false) }
  }

  async function withdraw(comment: CaseComment) {
    if (busy || uncertain) return
    clearAction(); setScope(comment.id); setBusy(true)
    try {
      const updated = await withdrawComment(id, comment.id, comment.version)
      replaceItem(updated); setConfirmWithdraw(null)
      setVersions(previous => { const next = { ...previous }; delete next[comment.id]; return next })
      setOpenVersions(null)
      setNotice('Comment withdrawn. Its earlier text stays in its edit history.')
    } catch (cause) {
      writeError(cause)
      if (cause instanceof ApiError && cause.status === 409) {
        setConfirmWithdraw(null)
        setError('This comment changed. Refresh comments before deciding whether to withdraw it.')
      }
    } finally { setBusy(false) }
  }

  const [reacting, setReacting] = useState<number | null>(null)
  async function toggleReaction(comment: CaseComment, reaction: ReactionKey, on: boolean) {
    if (reacting !== null) return
    setReacting(comment.id); setError('')
    try { replaceItem(await setReaction(id, comment.id, reaction, on)) }
    catch (cause) { setScope(comment.id); setError(message(cause)) }
    finally { setReacting(null) }
  }

  async function loadVersions(commentId: number) {
    setVersionError('')
    try {
      const result = await listCommentVersions(id, commentId)
      setVersions(previous => ({ ...previous, [commentId]: result }))
    } catch (cause) { setVersionError(message(cause)) }
  }
  function toggleVersions(commentId: number) {
    if (openVersions === commentId) { setOpenVersions(null); return }
    setOpenVersions(commentId); setVersionError('')
    if (!versions[commentId]) void loadVersions(commentId)
  }

  async function loadOlder() {
    if (!page || page.offset === 0 || olderBusy) return
    const offset = Math.max(0, page.offset - PAGE_SIZE)
    setOlderBusy(true); setLoadError('')
    try {
      const older = await listComments(id, page.offset - offset, offset)
      setPage(previous => previous ? { ...previous, offset, total: older.total, items: [...older.items, ...previous.items] } : older)
    } catch (cause) { setLoadError(message(cause)) }
    finally { setOlderBusy(false) }
  }

  const feedback = (at: Scope) => <>
    {error && scope === at && <p className="case-feedback" role="alert">{error}</p>}
    {uncertain && scope === at && <div className="case-feedback" role="alert"><p>The result of that request is uncertain. Check the latest comments before submitting again; your draft is kept.</p><button className="button" type="button" disabled={loading} onClick={() => void refresh()}>Check latest comments</button></div>}
    {review && scope === at && <div className="case-feedback" role="status"><p>Review the latest comments before deciding whether to submit your draft again.</p>
      <button className="button" type="button" onClick={() => setReview(false)}>I reviewed the comments — keep my draft</button>
      <button className="button subtle" type="button" onClick={() => { update({ body: '', replacesCommentId: null }); setReview(false) }}>Discard comment draft</button>
    </div>}
  </>
  const count = page?.total ?? 0
  return <section id="case-comments" className="comments-thread case-section" aria-label="Case comments" tabIndex={-1}>
    <div className="comments-header">
      <h2>Comments{page && <span className="comments-count">{count}</span>}</h2>
      <button className="button subtle comments-refresh" type="button" disabled={loading || busy} onClick={() => void refresh()}><Icon name="refresh" size={15} />Refresh</button>
    </div>
    <p className="sr-only" role="status">{notice}</p>
    {loadError && <div className="case-feedback" role="alert"><p>{loadError}</p><button className="button" type="button" disabled={loading} onClick={() => void refresh()}>Retry comments</button></div>}
    <ol className="comments-timeline">
      {loading && page === null && <li className="comments-note"><p role="status" className="loading-line"><span className="mini-spinner" />Loading comments…</p></li>}
      {page?.total === 0 && <li className="comments-note"><p>No comments yet.</p></li>}
      {page && page.offset > 0 && <li className="comments-note"><button className="button comments-older" type="button" disabled={olderBusy} onClick={() => void loadOlder()}>{olderBusy ? 'Loading…' : `Show ${page.offset} earlier ${page.offset === 1 ? 'comment' : 'comments'}`}</button></li>}
      {page?.items.map(comment => {
        const own = comment.author_user_id === userId
        const editing = !readOnly && draft.editCommentId === comment.id
        const name = comment.author_display_name ?? 'Unknown colleague'
        const versionsOpen = openVersions === comment.id
        const canChange = !readOnly && own && !comment.is_withdrawn && !editing
        const versionsPanel = versionsOpen && <div className="comment-versions" aria-label={`Versions of comment by ${comment.author_display_name ?? 'colleague'}`}>
          {versionError ? <p role="alert">{versionError} <button className="link" type="button" onClick={() => void loadVersions(comment.id)}>Retry</button></p>
            : !versions[comment.id] ? <p role="status" className="loading-line"><span className="mini-spinner" />Loading versions…</p>
            : <ol>{versions[comment.id].map(version => <li key={version.version}><span className="comment-version-label">{version.kind === 'created' ? 'Original' : version.kind === 'edited' ? `Correction ${version.version - 1}` : 'Withdrawn'} · <time dateTime={version.occurred_at} title={formatDateTimeSeconds(version.occurred_at)}>{when(version.occurred_at)}</time></span>{version.body !== null && <p>{version.body}</p>}</li>)}</ol>}
        </div>
        if (comment.is_withdrawn) return <li id={`comment-${comment.id}`} className={`comment-entry is-withdrawn ${fresh.has(comment.id) ? 'is-new' : ''}`} key={comment.id}>
          <span className="comment-avatar is-small" aria-hidden="true"><Icon name="info" size={14} /></span>
          <div className="comment-box">
            <div className="comment-withdrawn"><p><strong>{name}{own ? ' (you)' : ''}</strong> <span>Comment withdrawn by author</span> · <time dateTime={comment.withdrawn_at ?? comment.updated_at} title={formatDateTimeSeconds(comment.withdrawn_at ?? comment.updated_at)}>{when(comment.withdrawn_at ?? comment.updated_at)}</time></p>
              <div className="comment-tools">
                <button className="comment-action" type="button" aria-expanded={versionsOpen} onClick={() => void toggleVersions(comment.id)}><Icon name="history" size={14} />{versionsOpen ? 'Hide versions' : 'View versions'}</button>
                {!readOnly && own && comment.replaced_by_comment_id === null && <button className="comment-action" type="button" disabled={busy || draft.editCommentId !== null} onClick={() => { update({ replacesCommentId: comment.id }); requestAnimationFrame(() => composerRef.current?.focus()) }}><Icon name="comment" size={14} />Write replacement</button>}
                {comment.replaced_by_comment_id !== null && <a className="comment-action" href={`#comment-${comment.replaced_by_comment_id}`}>See replacement</a>}
              </div>
            </div>
            {versionsPanel}
            {feedback(comment.id)}
          </div>
        </li>
        return <li id={`comment-${comment.id}`} className={`comment-entry ${own ? 'is-own' : ''} ${fresh.has(comment.id) ? 'is-new' : ''}`} key={comment.id}>
          <span className={`comment-avatar ${own ? 'is-me' : ''}`} aria-hidden="true">{initials(name)}</span>
          <article className="comment-box" aria-label={`Comment by ${name}`}>
            <header className="comment-heading">
              <p><strong>{name}{own ? <span className="comment-you"> (you)</span> : ''}</strong> <span>commented</span> <time dateTime={comment.created_at} title={formatDateTimeSeconds(comment.created_at)}>{when(comment.created_at)}</time>
                {comment.is_edited && <span className="comment-edited"> · edited</span>}</p>
              {!editing && <div className="comment-tools">
                {comment.version > 1 && <button className="comment-action" type="button" aria-expanded={versionsOpen} onClick={() => void toggleVersions(comment.id)}><Icon name="history" size={14} />{versionsOpen ? 'Hide versions' : 'View versions'}</button>}
                {canChange && <><button className="comment-action" type="button" disabled={busy || draft.editCommentId !== null} onClick={() => startEdit(comment)}><Icon name="file" size={14} />Correct</button>
                  <button className="comment-action is-danger" type="button" disabled={busy || draft.editCommentId !== null} onClick={() => setConfirmWithdraw(comment.id)}>Withdraw</button></>}
              </div>}
            </header>
            {comment.replaces_comment_id !== null && <a className="comment-context" href={`#comment-${comment.replaces_comment_id}`}><Icon name="refresh" size={13} />Replacement for a withdrawn comment</a>}
            {editing ? <form className="comment-edit" onSubmit={event => void saveEdit(event, comment)}>
              <CommentEditor caseId={id} id={`comment-edit-${comment.id}`} label="Correct your comment" value={draft.editBody} invalid={!!fieldError} attachments={attachments} onUploading={setUploading} onError={text => { setScope(comment.id); setError(text) }} onChange={value => { update({ editBody: value }); setFieldError('') }} />
              {fieldError && <small className="field-error" role="alert">{fieldError}</small>}
              {conflict && <div className="case-feedback" role="alert"><p>A newer version was saved. Your draft is still here.</p><p className="comment-conflict-latest">Latest: {conflict.is_withdrawn ? 'Comment withdrawn' : conflict.body}</p>{conflict.is_withdrawn
                ? <button className="button" type="button" onClick={() => { replaceItem(conflict); update({ body: draft.editBody, replacesCommentId: conflict.replaced_by_comment_id === null ? conflict.id : null, editCommentId: null, editVersion: null, editBody: '' }); setConflict(null); setError(''); requestAnimationFrame(() => composerRef.current?.focus()) }}>Use my draft as a new comment</button>
                : <button className="button" type="button" onClick={() => { replaceItem(conflict); update({ editVersion: conflict.version }); setConflict(null); setError('') }}>Use latest version and keep my draft</button>}</div>}
              {feedback(comment.id)}
              <div className="comment-form-actions"><span className="comment-hint">Earlier text stays in the edit history.</span><button className="button" type="button" disabled={busy} onClick={() => { update({ editCommentId: null, editVersion: null, editBody: '' }); setConflict(null); setFieldError('') }}>Cancel edit</button><button className="button primary" type="submit" disabled={busy || uncertain || !!conflict || uploading > 0 || !validBody(draft.editBody)}>{busy ? 'Saving…' : 'Save correction'}</button></div>
            </form> : <Markdown className="comment-body" source={comment.body ?? ''} caseId={id} />}
            {!readOnly && !editing && <Reactions comment={comment} busy={reacting === comment.id} onToggle={(reaction, on) => void toggleReaction(comment, reaction, on)} />}
            {versionsPanel}
            {confirmWithdraw === comment.id && <div className="comment-confirm" role="group" aria-label="Confirm withdrawal"><p>Withdraw this comment? Colleagues can still read the earlier text in its edit history.</p><div><button className="button" type="button" disabled={busy} onClick={() => setConfirmWithdraw(null)}>Cancel</button><button className="button danger" type="button" disabled={busy} onClick={() => void withdraw(comment)}>Confirm withdraw</button></div></div>}
            {!editing && feedback(comment.id)}
          </article>
        </li>
      })}
      {!readOnly && <li className="comment-entry is-composer">
        <span className="comment-avatar is-me" aria-hidden="true">{initials(me)}</span>
        <form className="comment-box comment-composer" onSubmit={event => void post(event)}>
          {draft.replacesCommentId !== null && <div className="comment-composer-head"><strong>Write a replacement</strong><button className="link" type="button" onClick={() => update({ replacesCommentId: null })}>Cancel replacement</button></div>}
          <CommentEditor caseId={id} textareaRef={composerRef} label="Comment" value={draft.body} placeholder="Leave a comment" invalid={!!fieldError && draft.editCommentId === null} attachments={attachments} onUploading={setUploading} onError={text => { setScope('compose'); setError(text) }} onChange={value => { update({ body: value }); setFieldError('') }} />
          {fieldError && draft.editCommentId === null && <small className="field-error" role="alert">{fieldError}</small>}
          {feedback('compose')}
          <div className="comment-form-actions"><span className="comment-hint">Visible to your team{draft.body.length > MAX_LENGTH * .8 ? ` · ${draft.body.length} / ${MAX_LENGTH}` : ''}</span>
            <button className="button primary" type="submit" disabled={busy || uncertain || review || uploading > 0 || draft.editCommentId !== null || !validBody(draft.body)}>{busy && scope === 'compose' ? 'Posting…' : draft.replacesCommentId === null ? 'Post comment' : 'Post replacement'}</button></div>
        </form>
      </li>}
    </ol>
  </section>
}
