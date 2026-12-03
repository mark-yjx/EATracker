import { beforeEach } from 'vitest'
import { mockNativeDialog } from './dialogEnvironment.ts'

beforeEach(() => {
  if (typeof HTMLDialogElement !== 'undefined') mockNativeDialog()
  if (typeof window !== 'undefined' && !window.matchMedia) {
    window.matchMedia = query => ({
      media: query, matches: false, onchange: null,
      addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
    })
  }
})
