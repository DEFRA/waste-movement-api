import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'receipt/undocumented-receipt-id-params.schema.json'
)

describe('undocumented-receipt-id-params schema', () => {
  test('accepts an undocumentedReceiptId', () => {
    expect(validateAjv({ undocumentedReceiptId: '25RCP7Q4' }).valid).toBe(true)
  })

  test('undocumentedReceiptId is required', () => {
    expect(validateAjv({}).valid).toBe(false)
  })

  test('a deliveryId is not accepted in its place', () => {
    expect(validateAjv({ deliveryId: '25KMT4Z9' }).valid).toBe(false)
  })

  // undocumentedReceiptId's own rules are covered by
  // undocumented-receipt-id.test.js — this confirms the $ref wiring is live.
  test('rejects an undocumentedReceiptId not in the ID format', () => {
    expect(validateAjv({ undocumentedReceiptId: 'NONEXISTENT' }).valid).toBe(
      false
    )
  })

  test('rejects an additional param beyond the declared ones', () => {
    expect(
      validateAjv({ undocumentedReceiptId: '25RCP7Q4', extra: 'not allowed' })
        .valid
    ).toBe(false)
  })
})
