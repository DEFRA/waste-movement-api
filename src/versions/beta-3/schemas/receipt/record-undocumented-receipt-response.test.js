import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'receipt/record-undocumented-receipt-response.schema.json'
)

describe('Feature: Record undocumented receipt response', () => {
  const body = {
    data: { undocumentedReceiptId: '25RCP7Q4' },
    validation: { warnings: [] }
  }

  test('a response with an undocumentedReceiptId and no warnings is accepted', () => {
    expect(validateAjv(body).valid).toBe(true)
  })

  test('a response is rejected when data is missing', () => {
    expect(validateAjv({ validation: { warnings: [] } }).valid).toBe(false)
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
