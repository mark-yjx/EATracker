// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { revealCaseSection } from './sectionNavigation.ts'

let frames: FrameRequestCallback[] = []
beforeEach(() => {
  frames = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  document.body.innerHTML = '<button id="trigger">Payment</button><details><section id="payment" tabindex="-1"><textarea aria-label="Comparison reason"></textarea></section></details>'
  document.getElementById('payment')!.scrollIntoView = vi.fn()
})
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = '' })
const renderFrames = () => { while (frames.length) frames.shift()!(0) }

test('a delayed section jump preserves an editor selected after navigation', () => {
  document.getElementById('trigger')!.focus()
  revealCaseSection('payment')
  const input = document.querySelector('textarea')!
  input.focus()
  input.value = 'Keep this comparison reason'
  renderFrames()
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('Keep this comparison reason')
  expect(document.getElementById('payment')!.scrollIntoView).not.toHaveBeenCalled()
})

test('uninterrupted keyboard navigation opens and focuses the requested section', () => {
  document.getElementById('trigger')!.focus()
  revealCaseSection('payment')
  renderFrames()
  expect(document.querySelector('details')!.open).toBe(true)
  expect(document.activeElement).toBe(document.getElementById('payment'))
})
