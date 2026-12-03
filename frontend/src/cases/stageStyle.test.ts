import assert from 'node:assert/strict'
import { test } from 'vitest'
import { lifecycleStages } from './lifecycle.ts'
import { stageStyle } from './stageStyle.ts'

const luminance = (hex: string) => hex.slice(1).match(/../g)!.map(v => parseInt(v, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0)
test('every real stage retains its label and has at least 4.5:1 small-text contrast', () => {
  for (const stage of lifecycleStages) {
    const style = stageStyle(stage)
    assert.equal(style.label, stage)
    assert.ok((luminance(style.background) + .05) / (luminance(style.foreground) + .05) >= 4.5, stage)
  }
  for (const unknown of ['Blocked', 'Finance follow-up', 'toString']) assert.equal(stageStyle(unknown).className, 'stage-unknown')
})
