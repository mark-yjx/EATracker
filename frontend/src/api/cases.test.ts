import assert from 'node:assert/strict'
import { test } from 'vitest'
import { newSubmissionId, creationPayload, ownerLabel } from './cases.ts'

test('newSubmissionId falls back to getRandomValues when randomUUID is missing', () => {
  const globalAny = globalThis as any
  const originalCrypto = globalAny.crypto
  Object.defineProperty(globalAny, 'crypto', {
    value: {
      getRandomValues: (arr: Uint8Array) => {
        arr.fill(0xab) 
        return arr
      }
    },
    configurable: true, 
    writable: true
  })

  try {
    const id = newSubmissionId()
    assert.equal(id.length, 32)
    assert.equal(id, 'abababababababababababababababab')
  } finally {
    Object.defineProperty(globalAny, 'crypto', {
      value: originalCrypto,
      configurable: true,
      writable: true
    })
  }
})

test('creationPayload strips empty strings and ignores non-string values', () => {
  const input = {
    subject: 'Valid subject',
    description: '   ', 
    business_reference: undefined, 
    approved_hours: ' 10 '
  } as any

  const payload = creationPayload(input)

  assert.deepEqual(payload, {
    subject: 'Valid subject',
    approved_hours: '10'
  })
})

test('ownerLabel handles unknown owners and inactive status', () => {
  assert.equal(ownerLabel({ owner_display_name: null, owner_active: true }), 'Unknown owner')
  assert.equal(ownerLabel({ owner_display_name: 'Alice', owner_active: false }), 'Alice (inactive)')
  assert.equal(ownerLabel({ owner_display_name: 'Bob', owner_active: true }), 'Bob')
})