import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('common/event-meta.schema.json')

const meta = {
  revision: 1,
  createdAt: '2026-01-15T09:31:02.418Z',
  updatedAt: '2026-01-15T09:31:02.418Z'
}

describe('Feature: Schema - metadata about a recorded event', () => {
  test('validation passes for a recorded event', () => {
    expect(validateAjv(meta).valid).toBe(true)
  })

  test.each(['revision', 'createdAt', 'updatedAt'])(
    'validation fails when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = meta
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test.each([
    ['0', 0],
    ['a fraction', 1.5],
    ['a string', '1']
  ])('validation fails when revision is %s', (_, revision) => {
    expect(validateAjv({ ...meta, revision }).valid).toBe(false)
  })

  test('validation fails when a timestamp is not a date-time', () => {
    expect(validateAjv({ ...meta, updatedAt: '2026-01-15' }).valid).toBe(false)
  })

  test('validation fails with an extra property', () => {
    expect(validateAjv({ ...meta, isCancelled: false }).valid).toBe(false)
  })
})
