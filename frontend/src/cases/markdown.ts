// A small, safe Markdown subset for case comments. It returns a tree that React renders as elements, so comment
// text is never interpreted as HTML (docs/comments-api.md §2): "<b>x</b>" stays literal text.
//
// Supported: paragraphs with line breaks, # to ### headings, **bold**, *italic*, ~~strike~~, `code`, fenced code
// blocks, > quotes, - / 1. lists, - [ ] task items, --- rules, [links](https://…), bare https:// links and
// ![images](document:<id>/v<version>) that refer to this case's private documents.

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong' | 'em' | 'del'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: Inline[] }
  | { type: 'image'; src: string; alt: string }
  | { type: 'break' }

export type ListItem = { checked: boolean | null; children: Inline[] }
export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { type: 'code'; lang: string; text: string }
  | { type: 'quote'; children: Block[] }
  | { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { type: 'rule' }

export type DocumentRef = { documentId: string; version: number }

const DOCUMENT_REF = /^document:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/v([1-9]\d{0,5})$/i

export function parseDocumentRef(href: string): DocumentRef | null {
  const match = DOCUMENT_REF.exec(href.trim())
  return match ? { documentId: match[1].toLowerCase(), version: Number(match[2]) } : null
}

export const documentRef = (documentId: string, version: number) => `document:${documentId}/v${version}`

// Immutable Case evidence uses its own namespace; legacy document references remain intact.
export function parseEvidenceRef(href: string): { id: string; version: number } | null {
  const match = /^evidence:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/v1$/i.exec(href.trim())
  return match ? { id: match[1].toLowerCase(), version: 1 } : null
}
export const evidenceRef = (id: string) => `evidence:${id}/v1`

/** Only web, mail and this case's document links are followed; anything else (javascript:, data:, …) stays text. */
export function safeHref(raw: string): string | null {
  const href = raw.trim()
  if (/^https?:\/\/[^\s]+$/i.test(href) || /^mailto:[^\s]+$/i.test(href)) return href
  return parseDocumentRef(href) || parseEvidenceRef(href) ? href : null
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/
const HEADING = /^ {0,3}(#{1,3})\s+(.*?)\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}>\s?(.*)$/
const ITEM = /^ {0,3}([-*+]|\d{1,9}[.)])\s+(.*)$/
const TASK = /^\[([ xX])\]\s+(.*)$/s

const startsBlock = (line: string) => FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line)

export function parseMarkdown(source: string): Block[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'))
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const fence = FENCE.exec(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`).test(lines[i])) body.push(lines[i++])
      i++ // the closing fence, or past the end when it is missing
      blocks.push({ type: 'code', lang: fence[2], text: body.join('\n') })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length as 1 | 2 | 3, children: parseInline(heading[2]) })
      i++
      continue
    }
    if (RULE.test(line)) { blocks.push({ type: 'rule' }); i++; continue }
    if (QUOTE.test(line)) {
      const body: string[] = []
      while (i < lines.length && QUOTE.test(lines[i])) body.push(QUOTE.exec(lines[i++])![1])
      blocks.push({ type: 'quote', children: parseBlocks(body) })
      continue
    }
    const item = ITEM.exec(line)
    if (item) {
      const ordered = /\d/.test(item[1])
      const start = ordered ? Number.parseInt(item[1], 10) : 1
      const items: string[] = []
      while (i < lines.length) {
        const next = ITEM.exec(lines[i])
        if (next && /\d/.test(next[1]) === ordered) { items.push(next[2]); i++; continue }
        // An indented line continues the previous item.
        if (items.length && lines[i].trim() && /^\s{2,}/.test(lines[i]) && !next) { items[items.length - 1] += `\n${lines[i].trim()}`; i++; continue }
        break
      }
      blocks.push({ type: 'list', ordered, start, items: items.map(text => {
        const task = TASK.exec(text)
        return task ? { checked: task[1] !== ' ', children: parseInline(task[2]) } : { checked: null, children: parseInline(text) }
      }) })
      continue
    }
    const body: string[] = []
    while (i < lines.length && lines[i].trim() && !(body.length && startsBlock(lines[i]))) body.push(lines[i++])
    blocks.push({ type: 'paragraph', children: parseInline(body.join('\n')) })
  }
  return blocks
}

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!~>|]/
const isWord = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char)

export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  let buffer = ''
  const flush = () => { if (buffer) { out.push({ type: 'text', text: buffer }); buffer = '' } }
  const push = (node: Inline) => { flush(); out.push(node) }
  let i = 0
  while (i < text.length) {
    const rest = text.slice(i)
    const char = text[i]
    const before = text[i - 1]
    if (char === '\\' && ESCAPABLE.test(text[i + 1] ?? '')) { buffer += text[i + 1]; i += 2; continue }
    if (char === '\n') { push({ type: 'break' }); i++; continue }
    let match: RegExpExecArray | null
    if (char === '`' && (match = /^(`+)([\s\S]*?[^`])\1(?!`)/.exec(rest))) {
      push({ type: 'code', text: match[2].replace(/^ (.*) $/s, '$1') }); i += match[0].length; continue
    }
    if (char === '!' && (match = /^!\[([^\]\n]*)\]\(\s*([^)\s]+)\s*\)/.exec(rest))) {
      const src = safeHref(match[2])
      if (src) { push({ type: 'image', src, alt: match[1] }); i += match[0].length; continue }
    }
    if (char === '[' && (match = /^\[([^\]\n]+)\]\(\s*([^)\s]+)\s*\)/.exec(rest))) {
      const href = safeHref(match[2])
      if (href) { push({ type: 'link', href, children: parseInline(match[1]).filter(node => node.type !== 'link') }); i += match[0].length; continue }
    }
    if (char === '<' && (match = /^<(https?:\/\/[^>\s]+)>/i.exec(rest))) {
      push({ type: 'link', href: match[1], children: [{ type: 'text', text: match[1] }] }); i += match[0].length; continue
    }
    if ((char === 'h' || char === 'H') && !isWord(before) && (match = /^https?:\/\/[^\s<>]*[^\s<>.,:;"'!?)\]]/i.exec(rest))) {
      push({ type: 'link', href: match[0], children: [{ type: 'text', text: match[0] }] }); i += match[0].length; continue
    }
    if ((char === '*' || char === '_') && rest[1] === char && !(char === '_' && isWord(before))) {
      const close = char === '*' ? /^\*\*(?=\S)([\s\S]*?\S)\*\*/ : /^__(?=\S)([\s\S]*?\S)__(?![\p{L}\p{N}])/u
      if ((match = close.exec(rest))) { push({ type: 'strong', children: parseInline(match[1]) }); i += match[0].length; continue }
    }
    if (char === '~' && (match = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) {
      push({ type: 'del', children: parseInline(match[1]) }); i += match[0].length; continue
    }
    if ((char === '*' || char === '_') && !(char === '_' && isWord(before))) {
      const close = char === '*' ? /^\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/ : /^_(?=[^\s_])([\s\S]*?[^\s_])_(?![\p{L}\p{N}_])/u
      if ((match = close.exec(rest))) { push({ type: 'em', children: parseInline(match[1]) }); i += match[0].length; continue }
    }
    buffer += char
    i++
  }
  flush()
  return out
}

/** The text a reader sees, used for previews and accessible names (formatting characters removed). */
export function plainText(nodes: Inline[]): string {
  return nodes.map(node => node.type === 'text' || node.type === 'code' ? node.text
    : node.type === 'break' ? ' ' : node.type === 'image' ? node.alt : plainText(node.children)).join('')
}
