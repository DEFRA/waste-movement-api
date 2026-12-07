import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'receipt/update-receipt-undocumented-response.schema.json'
)

describe('Feature: Update undocumented receipt response', () => {
  const body = { data: null, validation: { warnings: [] } }

  test('a response with null data is accepted', () => {
    expect(validateAjv(body).valid).toBe(true)
  })

  test.each(['data', 'validation'])(
    'a response is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = body
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test('a response is rejected when data is not null', () => {
    expect(validateAjv({ ...body, data: {} }).valid).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    expect(validateAjv({ ...body, extra: true }).valid).toBe(false)
  })
})
