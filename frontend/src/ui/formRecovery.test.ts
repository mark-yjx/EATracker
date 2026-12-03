import { expect, test } from 'vitest'
import { ApiError, NetworkError } from '../api/http.ts'
import { responseFields, valuesMatch, writeFailure } from './formRecovery.tsx'

test('only definite request rejection allows immediate correction; conflicts, authorization and uncertain outcomes stay separate', () => {
  const failure = (status: number) => new ApiError(status, 'TEST', 'Synthetic error', {}, undefined, {})
  for (const status of [400, 413, 415, 422, 429]) expect(writeFailure(failure(status))).toBe('rejected')
  for (const status of [404, 409, 412]) expect(writeFailure(failure(status))).toBe('conflict')
  for (const status of [401, 403]) expect(writeFailure(failure(status))).toBe('authorization')
  for (const status of [408, 500, 502, 503, 504]) expect(writeFailure(failure(status))).toBe('uncertain')
  expect(writeFailure(new NetworkError())).toBe('uncertain')
  expect(writeFailure(new Error('No response'))).toBe('uncertain')
  const validation = new ApiError(422, 'VALIDATION_ERROR', 'Invalid', { 'body.description': 'Explain the next action.' }, undefined, {})
  expect(responseFields(validation)).toEqual({ description: 'Explain the next action.' })
  expect(valuesMatch({ cutoff: '2026-10-23T01:00:00Z' }, { cutoff: '2026-10-23T01:00:00.000Z' })).toBe(true)
  expect(valuesMatch({ deadline: null }, { deadline: '2026-10-23T01:00:00Z' })).toBe(false)
})
