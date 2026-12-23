import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'delivery/record-delivery-response.schema.json'
)

describe('Feature: Record delivery response', () => {
  const response = {
    data: { deliveryId: '25KMT4Z9' },
    meta: {
      revision: 1,
      createdAt: '2026-01-15T09:31:02.418Z',
      updatedAt: '2026-01-15T09:31:02.418Z'
    },
    validation: { warnings: [] }
  }

  test('a response with one Delivery ID is accepted', () => {
    expect(validateAjv(response).valid).toBe(true)
  })

  test('a response is rejected when meta is missing', () => {
    const { meta: _, ...rest } = response
    expect(validateAjv(rest).valid).toBe(false)
  })

  test('a response is rejected when data is missing', () => {
    const { data: _, ...rest } = response
    expect(validateAjv(rest).valid).toBe(false)
  })

  test('a response is rejected when deliveryId is missing', () => {
    expect(validateAjv({ ...response, data: {} }).valid).toBe(false)
  })

  test('a response is rejected when deliveryId is malformed', () => {
    expect(
      validateAjv({ ...response, data: { deliveryId: 'nope' } }).valid
    ).toBe(false)
  })

  // The old shape: one request no longer records several Deliveries.
  test('a response is rejected when it carries a list of deliveries', () => {
    expect(
      validateAjv({
        ...response,
        data: { deliveries: [{ deliveryId: '25KMT4Z9' }] }
      }).valid
    ).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    expect(validateAjv({ ...response, extra: 1 }).valid).toBe(false)
  })

  test('a response is rejected when data has an extra property', () => {
    expect(
      validateAjv({ ...response, data: { ...response.data, extra: 1 } }).valid
    ).toBe(false)
  })
})
