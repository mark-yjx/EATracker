import assert from 'node:assert/strict'
import { test } from 'vitest'
import { validateCaseForm, emptyCaseForm } from './validation.ts'

test('validation catches overlong description and invalid work dates', () => {
  const longDescForm = {
    ...emptyCaseForm,
    subject: 'Valid Subject',
    description: 'a'.repeat(2001)
  }
  const longDescErrors = validateCaseForm(longDescForm)
  assert.equal(longDescErrors.description, 'Use 2000 characters or fewer.')
  const invalidDateForm = {
    ...emptyCaseForm,
    subject: 'Valid Subject',
    description: 'Valid Description',
    work_end_date: '2024-02-30'
  }
  const dateErrors = validateCaseForm(invalidDateForm)
  assert.equal(dateErrors.work_end_date, 'Enter a valid date.')
  const invalidStartForm = {
    ...emptyCaseForm,
    subject: 'Valid Subject',
    description: 'Valid Description',
    work_start_date: '2024-02-30'
  }
  const startErrors = validateCaseForm(invalidStartForm)
  assert.equal(startErrors.work_start_date, 'Enter a valid date.')
})