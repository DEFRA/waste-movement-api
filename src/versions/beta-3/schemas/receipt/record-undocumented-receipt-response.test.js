import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'receipt/record-undocumented-receipt-response.schema.json'
)

describe('Feature: Record undocumented receipt response', () => {
  const body = {
    data: { undocumentedReceiptId: '25RCP7Q4' },
    meta: {
      revision: 1,
      createdAt: '2026-01-15T09:31:02.418Z',
      updatedAt: '2026-01-15T09:31:02.418Z'
    },
    validation: { warnings: [] }
  }

  test('a response with an undocumentedReceiptId and no warnings is accepted', () => {
    expect(validateAjv(body).valid).toBe(true)
  })

  test('a response is rejected when meta is missing', () => {
    const { meta: _, ...rest } = body
    expect(validateAjv(rest).valid).toBe(false)
  })

  test('a response is rejected when data is missing', () => {
    const { data: _, ...rest } = body
    expect(validateAjv(rest).valid).toBe(false)
  })

  test('a response is rejected when undocumentedReceiptId is missing', () => {
    expect(validateAjv({ ...body, data: {} }).valid).toBe(false)
  })

  test('a response is rejected when it returns a deliveryId instead', () => {
    expect(
      validateAjv({ ...body, data: { deliveryId: '25KMT4Z9' } }).valid
    ).toBe(false)
  })

  test('a response is rejected when undocumentedReceiptId is not a string', () => {
    expect(
      validateAjv({ ...body, data: { undocumentedReceiptId: 42 } }).valid
    ).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    expect(validateAjv({ ...body, extra: true }).valid).toBe(false)
  })
})
