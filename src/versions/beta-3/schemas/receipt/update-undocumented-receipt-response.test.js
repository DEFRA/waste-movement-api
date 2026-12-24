import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'receipt/update-undocumented-receipt-response.schema.json'
)

describe('Feature: Update undocumented receipt response', () => {
  const body = {
    data: { undocumentedReceiptId: '25RCP7Q4' },
    meta: {
      revision: 2,
      createdAt: '2026-01-15T09:31:02.418Z',
      updatedAt: '2026-01-16T11:04:57.120Z'
    },
    validation: { warnings: [] }
  }

  test('a response with its undocumentedReceiptId, meta and no warnings is accepted', () => {
    expect(validateAjv(body).valid).toBe(true)
  })

  test.each(['data', 'meta', 'validation'])(
    'a response is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = body
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test.each([
    ['null', null],
    ['an empty object', {}],
    ['a malformed undocumentedReceiptId', { undocumentedReceiptId: 'nope' }],
    ['another ID instead', { deliveryId: '25KMT4Z9' }]
  ])('a response is rejected when data is %s', (_, data) => {
    expect(validateAjv({ ...body, data }).valid).toBe(false)
  })

  test.each([
    ['revision is 0', { revision: 0 }],
    ['createdAt is not a date-time', { createdAt: 'yesterday' }]
  ])('a response is rejected when %s', (_, change) => {
    expect(
      validateAjv({ ...body, meta: { ...body.meta, ...change } }).valid
    ).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    expect(validateAjv({ ...body, extra: true }).valid).toBe(false)
  })

  test('a response is rejected when data has an extra property', () => {
    expect(
      validateAjv({ ...body, data: { ...body.data, extra: 1 } }).valid
    ).toBe(false)
  })
})
