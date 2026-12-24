import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'collection/record-collection-response.schema.json'
)

describe('Feature: Record collection response', () => {
  const body = {
    data: { movementId: '25HRA0B2' },
    meta: {
      revision: 1,
      createdAt: '2026-01-15T09:31:02.418Z',
      updatedAt: '2026-01-15T09:31:02.418Z'
    },
    validation: { warnings: [] }
  }

  test('a response with its movementId, meta and no warnings is accepted', () => {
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
    ['a malformed movementId', { movementId: 'nope' }],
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
