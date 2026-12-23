import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'movement/create-movement-response.schema.json'
)

describe('Feature: Create movement response', () => {
  const body = {
    data: { movementId: '25HRA0B2' },
    meta: {
      revision: 1,
      createdAt: '2026-01-15T09:31:02.418Z',
      updatedAt: '2026-01-15T09:31:02.418Z'
    },
    validation: { warnings: [] }
  }

  test('a response with a movementId and no warnings is accepted', () => {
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

  test('a response is rejected when movementId is missing', () => {
    expect(validateAjv({ ...body, data: {} }).valid).toBe(false)
  })

  test('a response is rejected when movementId is not a string', () => {
    expect(validateAjv({ ...body, data: { movementId: 123 } }).valid).toBe(
      false
    )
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
