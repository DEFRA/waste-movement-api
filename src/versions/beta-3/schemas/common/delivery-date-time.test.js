import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('common/delivery-date-time.schema.json')

describe('delivery-date-time schema', () => {
  test.each([
    ['2026-09-15T12:12:28Z'],
    ['2026-09-15T12:12:28.123Z'],
    ['2026-09-15T13:12:28+01:00']
  ])('accepts the ISO 8601 date-time %j', (value) => {
    expect(validateAjv(value).valid).toBe(true)
  })

  test.each([
    ['15/09/2026'],
    ['14:30-12-12-25'],
    ['2026-09-15'],
    ['2026-09-15T12:12:28'],
    ['']
  ])(
    'rejects %j, which is not an ISO 8601 date-time with a timezone',
    (value) => {
      const { valid, errors } = validateAjv(value)

      expect(valid).toBe(false)
      expect(errors).toContainEqual(
        expect.objectContaining({ keyword: 'format' })
      )
    }
  )
})
