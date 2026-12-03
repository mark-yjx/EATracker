import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react'
import { documentPage, listDocumentVersions } from '../api/documents.ts'
import { ApiError } from '../api/http.ts'
import Icon from '../ui/Icon.tsx'
import { parseDocumentRef, parseEvidenceRef, parseMarkdown, type Block, type DocumentRef, type Inline } from './markdown.ts'
import CommentAttachment from './CommentAttachment.tsx'

/** Loads one private preview page into an in-memory object URL, revoked when the view goes away. */
function usePage(caseId: number, ref: DocumentRef, page: number) {
  const [state, setState] = useState<{ url?: string; error?: string }>({})
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    setState({})
    documentPage(caseId, ref.documentId, ref.version, page, controller.signal).then(blob => {
      if (controller.signal.aborted) return
      url = URL.createObjectURL(blob)
      setState({ url })
    }).catch(cause => {
      if (!controller.signal.aborted) setState({ error: cause instanceof ApiError && cause.status === 404 ? 'Attachment not found on this case' : 'Attachment unavailable' })
    })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [caseId, ref.documentId, ref.version, page])
  return state
}

function DocumentImage({ caseId, ref, alt }: { caseId: number; ref: DocumentRef; alt: string }) {
  const { url, error } = usePage(caseId, ref, 1)
  const [wide, setWide] = useState(false)
  if (error) return <span className="md-attachment is-missing"><Icon name="warning" size={14} />{error}{alt ? `: ${alt}` : ''}</span>
  if (!url) return <span className="md-image-loading" role="status"><span className="sr-only">Loading image {alt}</span></span>
  return <button type="button" className={`md-image-button ${wide ? 'is-wide' : ''}`} aria-label={`${alt || 'Attached image'}, ${wide ? 'shrink' : 'enlarge'}`} onClick={() => setWide(value => !value)}>
    <img className="md-image" src={url} alt={alt} />
  </button>
}

function DocumentPreview({ caseId, ref }: { caseId: number; ref: DocumentRef }) {
  const [pages, setPages] = useState<number | null>(null)
  const [page, setPage] = useState(1)
  useEffect(() => {
    const controller = new AbortController()
    listDocumentVersions(caseId, ref.documentId, controller.signal)
      .then(versions => { if (!controller.signal.aborted) setPages(versions.find(item => item.version === ref.version)?.page_count ?? 1) })
      .catch(() => { if (!controller.signal.aborted) setPages(1) })
    return () => controller.abort()
  }, [caseId, ref.documentId, ref.version])
  const { url, error } = usePage(caseId, ref, page)
  return <span className="md-preview">
    {error ? <span className="md-attachment is-missing"><Icon name="warning" size={14} />{error}</span>
      : url ? <img className="md-preview-page" src={url} alt={`Page ${page}`} /> : <span className="md-image-loading" role="status"><span className="sr-only">Loading page {page}</span></span>}
    {pages !== null && pages > 1 && <span className="md-pager">
      <button type="button" className="comment-action" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button type="button" className="comment-action" disabled={page >= pages} onClick={() => setPage(value => value + 1)}>Next</button>
    </span>}
  </span>
}

function DocumentLink({ caseId, ref, children }: { caseId: number; ref: DocumentRef; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <span className="md-file-wrap">
    <button type="button" className="md-file" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Icon name="file" size={15} /><span>{children}</span><span className="md-file-action">{open ? 'Hide' : 'Preview'}</span>
    </button>
    {open && <DocumentPreview caseId={caseId} ref={ref} />}
  </span>
}

function hostOf(href: string) {
  try { return new URL(href).host } catch { return href }
}

function InlineView({ nodes, caseId }: { nodes: Inline[]; caseId?: number }) {
  return <>{nodes.map((node, index) => {
    switch (node.type) {
      case 'text': return <Fragment key={index}>{node.text}</Fragment>
      case 'break': return <br key={index} />
      case 'code': return <code key={index}>{node.text}</code>
      case 'strong': return <strong key={index}><InlineView nodes={node.children} caseId={caseId} /></strong>
      case 'em': return <em key={index}><InlineView nodes={node.children} caseId={caseId} /></em>
      case 'del': return <del key={index}><InlineView nodes={node.children} caseId={caseId} /></del>
      case 'link': {
        const evidence = parseEvidenceRef(node.href)
        if (evidence && !caseId) return <span key={index}>{inlineText(node.children) || 'Attachment'}</span>
        if (evidence && caseId) return <CommentAttachment key={index} caseId={caseId} evidenceId={evidence.id} name={inlineText(node.children) || 'Attachment'} />
        const ref = parseDocumentRef(node.href)
        if (ref && !caseId) return <span key={index}>{inlineText(node.children)}</span>
        if (ref && caseId) return <DocumentLink key={index} caseId={caseId} ref={ref}><InlineView nodes={node.children} caseId={caseId} /></DocumentLink>
        const external = /^https?:/i.test(node.href)
        return <a key={index} className="md-link" href={node.href} {...(external ? { target: '_blank', rel: 'noopener noreferrer nofollow' } : {})}>
          <InlineView nodes={node.children} caseId={caseId} />{external && <span className="sr-only"> (opens in a new tab)</span>}</a>
      }
      case 'image': {
        const evidence = parseEvidenceRef(node.src)
        if (evidence && !caseId) return <span key={index}>{node.alt || 'Attachment'}</span>
        if (evidence && caseId) return <CommentAttachment key={index} caseId={caseId} evidenceId={evidence.id} name={node.alt || 'Attached image'} image />
        const ref = parseDocumentRef(node.src)
        if (ref && !caseId) return <span key={index}>{node.alt || 'Image'}</span>
        if (ref && caseId) return <DocumentImage key={index} caseId={caseId} ref={ref} alt={node.alt} />
        // Remote images are not fetched: they would tell a third party who opened this case.
        return <a key={index} className="md-attachment is-external" href={node.src} target="_blank" rel="noopener noreferrer nofollow" title="External images are not loaded">
          <Icon name="file" size={14} />{node.alt || 'Image'} · {hostOf(node.src)}<span className="sr-only"> (external image, opens in a new tab)</span></a>
      }
    }
  })}</>
}

function inlineText(nodes: Inline[]): string {
  return nodes.map(node => node.type === 'text' || node.type === 'code' ? node.text : 'children' in node ? inlineText(node.children) : node.type === 'image' ? node.alt : '').join('')
}

/** Plain summaries and control names must not expose Markdown syntax or contain nested links. */
export function markdownText(source: string): string {
  const text = (block: Block): string => {
    switch (block.type) {
      case 'paragraph': case 'heading': return inlineText(block.children)
      case 'code': return block.text
      case 'quote': return block.children.map(text).join('\n')
      case 'list': return block.items.map(item => inlineText(item.children)).join('\n')
      case 'rule': return ''
    }
  }
  return parseMarkdown(source).map(text).filter(Boolean).join('\n')
}

function BlockView({ block, caseId }: { block: Block; caseId?: number }) {
  switch (block.type) {
    case 'paragraph': return <p><InlineView nodes={block.children} caseId={caseId} /></p>
    // Comment headings are styled text, so they do not break the page's heading outline.
    case 'heading': return <p className={`md-heading is-h${block.level}`}><InlineView nodes={block.children} caseId={caseId} /></p>
    case 'code': return <pre><code>{block.text}</code></pre>
    case 'quote': return <blockquote>{block.children.map((child, index) => <BlockView key={index} block={child} caseId={caseId} />)}</blockquote>
    case 'rule': return <hr />
    case 'list': {
      const items = block.items.map((item, index) => <li key={index} className={item.checked === null ? undefined : 'md-task'}>
        {item.checked !== null && <input type="checkbox" checked={item.checked} disabled aria-label={item.checked ? 'Done' : 'Not done'} />}
        <span><InlineView nodes={item.children} caseId={caseId} /></span></li>)
      return block.ordered ? <ol start={block.start}>{items}</ol> : <ul>{items}</ul>
    }
  }
}

export default function Markdown({ source, caseId, className = '' }: { source: string; caseId?: number; className?: string }) {
  const blocks = useMemo(() => parseMarkdown(source), [source])
  return <div className={`md ${className}`}>{blocks.map((block, index) => <BlockView key={index} block={block} caseId={caseId} />)}</div>
}
