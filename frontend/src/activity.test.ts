import assert from 'node:assert/strict'
import { describe, it } from 'vitest'
import { ACTIVITY_PING_INTERVAL_MS, shouldPing } from './activity.ts'

describe('shouldPing', () => {
  it('waits for the interval, so a busy user does not call the server on every click', () => {
    assert.equal(shouldPing(0, ACTIVITY_PING_INTERVAL_MS - 1), false)
    assert.equal(shouldPing(0, ACTIVITY_PING_INTERVAL_MS), true)
  })
  it('keeps the interval well inside the 30-minute idle expiry', () => {
    assert.ok(ACTIVITY_PING_INTERVAL_MS * 3 < 30 * 60 * 1000)
  })
})
