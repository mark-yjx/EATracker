import assert from 'node:assert/strict'
import { test } from 'vitest'
import { documentRef, parseDocumentRef, parseInline, parseMarkdown, plainText, safeHref } from './markdown.ts'

test('HTML stays literal text', () => {
  assert.deepEqual(parseMarkdown('<b>Timesheet received</b> from HR'), [
    { type: 'paragraph', children: [{ type: 'text', text: '<b>Timesheet received</b> from HR' }] },
  ])
})

test('inline formatting, code and line breaks', () => {
  assert.deepEqual(parseInline('**Paid** in *the* `31 Oct` run ~~24 Oct~~\nnext'), [
    { type: 'strong', children: [{ type: 'text', text: 'Paid' }] },
    { type: 'text', text: ' in ' },
    { type: 'em', children: [{ type: 'text', text: 'the' }] },
    { type: 'text', text: ' ' },
    { type: 'code', text: '31 Oct' },
    { type: 'text', text: ' run ' },
    { type: 'del', children: [{ type: 'text', text: '24 Oct' }] },
    { type: 'break' },
    { type: 'text', text: 'next' },
  ])
})

test('identifiers with underscores and stray asterisks are not formatting', () => {
  assert.deepEqual(parseInline('agreed_rate and approved_hours'), [{ type: 'text', text: 'agreed_rate and approved_hours' }])
  assert.deepEqual(parseInline('3 * 4 = 12'), [{ type: 'text', text: '3 * 4 = 12' }])
  assert.deepEqual(parseInline('\\*not italic\\*'), [{ type: 'text', text: '*not italic*' }])
})

test('only web, mail and case-document links are followed', () => {
  assert.equal(safeHref('https://www.example.org/hr'), 'https://www.example.org/hr')
  assert.equal(safeHref('javascript:alert(1)'), null)
  assert.equal(safeHref('data:text/html,hi'), null)
  assert.deepEqual(parseInline('[x](javascript:alert(1))'), [{ type: 'text', text: '[x](javascript:alert(1))' }])
  assert.deepEqual(parseInline('see https://example.org/a.pdf.'), [
    { type: 'text', text: 'see ' },
    { type: 'link', href: 'https://example.org/a.pdf', children: [{ type: 'text', text: 'https://example.org/a.pdf' }] },
    { type: 'text', text: '.' },
  ])
})

test('document references name a case document and version', () => {
  const id = '0b68b114-37c2-4d93-8eb2-241a551c7278'
  assert.deepEqual(parseDocumentRef(`document:${id}/v2`), { documentId: id, version: 2 })
  assert.equal(parseDocumentRef('document:not-a-uuid/v1'), null)
  assert.deepEqual(parseInline(`![Letter](document:${id}/v1)`), [{ type: 'image', src: `document:${id}/v1`, alt: 'Letter' }])
})

test('blocks: headings, lists, tasks, quotes, code and rules', () => {
  const blocks = parseMarkdown('### Status\n- [x] Letter signed\n- [ ] Timesheet\n  week 6\n\n1. Call HR\n2. Update case\n\n> HR confirmed\n\n```\nAEA-2026-000002\n```\n---')
  assert.deepEqual(blocks.map(block => block.type), ['heading', 'list', 'list', 'quote', 'code', 'rule'])
  const tasks = blocks[1]
  assert.ok(tasks.type === 'list' && !tasks.ordered)
  assert.deepEqual(tasks.items.map(item => [item.checked, plainText(item.children)]), [[true, 'Letter signed'], [false, 'Timesheet week 6']])
  const steps = blocks[2]
  assert.ok(steps.type === 'list' && steps.ordered && steps.start === 1 && steps.items.length === 2)
  assert.deepEqual(blocks[4], { type: 'code', lang: '', text: 'AEA-2026-000002' })
})

test('document references reject invalid versions', () => {
  const id = '0b68b114-37c2-4d93-8eb2-241a551c7278'
  assert.equal(parseDocumentRef(`document:${id}/v0`), null)
  assert.equal(parseDocumentRef(`document:${id}/vabc`), null)
  assert.equal(parseDocumentRef(`document:${id}`), null) // 没有版本号
  assert.equal(parseDocumentRef(`document:${id}/v-1`), null)
})

test('safeHref allows mailto and document protocols', () => {
  assert.equal(safeHref('mailto:hr@example.org'), 'mailto:hr@example.org')
  assert.equal(
    safeHref('document:0b68b114-37c2-4d93-8eb2-241a551c7278/v1'),
    'document:0b68b114-37c2-4d93-8eb2-241a551c7278/v1'
  )
})

test('parseMarkdown handles empty lines and horizontal rules', () => {
  const blocks = parseMarkdown('\n\n---\n\n')
  assert.deepEqual(blocks.map(b => b.type), ['rule'])
})

test('safeHref covers mailto and uppercase https', () => {
  assert.equal(safeHref('mailto:hr@example.org'), 'mailto:hr@example.org')
  assert.equal(safeHref('HTTPS://example.org'), 'HTTPS://example.org') // 覆盖 https? 的正则分支
})

test('parseMarkdown handles all rule markers', () => {
  assert.deepEqual(parseMarkdown('***').map(b => b.type), ['rule'])
  assert.deepEqual(parseMarkdown('___').map(b => b.type), ['rule'])
})

test('parseInline covers escaped chars, uppercase autolinks and image alt', () => {
  assert.deepEqual(parseInline('\\*not italic\\*'), [{ type: 'text', text: '*not italic*' }])
  assert.deepEqual(parseInline('Http://example.org').map(n => n.type), ['link'])
  assert.equal(plainText([{ type: 'image', src: 'document:x/v1', alt: 'Letter' }]), 'Letter')
  assert.equal(plainText([{ type: 'break' }]), ' ')
})

test('documentRef builds the document link string', () => {
  assert.equal(
    documentRef('0b68b114-37c2-4d93-8eb2-241a551c7278', 2),
    'document:0b68b114-37c2-4d93-8eb2-241a551c7278/v2'
  )
})

test('startsBlock stops a paragraph when a quote or list follows without a blank line', () => {
  const quoteBlocks = parseMarkdown('paragraph line\n> quoted line')
  assert.deepEqual(quoteBlocks.map(b => b.type), ['paragraph', 'quote'])
  const itemBlocks = parseMarkdown('paragraph line\n- list item')
  assert.deepEqual(itemBlocks.map(b => b.type), ['paragraph', 'list'])
})

test('parseInline handles angle-bracket autolinks', () => {
  assert.deepEqual(parseInline('<https://example.com>'), [
    { type: 'link', href: 'https://example.com', children: [{ type: 'text', text: 'https://example.com' }] },
  ])
})

test('markdown covers failed regex matches', () => {
  assert.deepEqual(parseInline('![alt]'), [{ type: 'text', text: '![alt]' }])
  assert.deepEqual(parseInline('[text]'), [{ type: 'text', text: '[text]' }])
  assert.deepEqual(parseInline('**b'), [{ type: 'text', text: '**b' }])
  assert.deepEqual(parseInline('_a_'), [{ type: 'em', children: [{ type: 'text', text: 'a' }] }])
  assert.deepEqual(parseInline('_a'), [{ type: 'text', text: '_a' }])
})

test('markdown covers invalid links and images that fail safeHref', () => {
  assert.deepEqual(parseInline('![alt](javascript:alert(1))'), [{ type: 'text', text: '![alt](javascript:alert(1))' }])
  assert.deepEqual(parseInline('[text](javascript:alert(1))'), [{ type: 'text', text: '[text](javascript:alert(1))' }])
  assert.deepEqual(parseInline('**b'), [{ type: 'text', text: '**b' }])
  assert.deepEqual(parseInline('a_b_c'), [{ type: 'text', text: 'a_b_c' }])
  assert.equal(plainText([{ type: 'strong', children: [{ type: 'text', text: 'bold' }] }]), 'bold')
})

test('markdown covers successful image/link rendering and underscore edge cases', () => {
  const id = '0b68b114-37c2-4d93-8eb2-241a551c7278'
  assert.deepEqual(parseInline(`![Letter](document:${id}/v1)`), [
    { type: 'image', src: `document:${id}/v1`, alt: 'Letter' }
  ])
  assert.deepEqual(parseInline('[Google](https://google.com)'), [
    { type: 'link', href: 'https://google.com', children: [{ type: 'text', text: 'Google' }] }
  ])
  assert.deepEqual(parseInline('__bold__'), [
    { type: 'strong', children: [{ type: 'text', text: 'bold' }] }
  ])
  assert.deepEqual(parseInline('*italic*'), [
    { type: 'em', children: [{ type: 'text', text: 'italic' }] }
  ])
  assert.deepEqual(parseInline('\\'), [{ type: 'text', text: '\\' }])
})