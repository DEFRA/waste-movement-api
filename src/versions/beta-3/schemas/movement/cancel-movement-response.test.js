import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'movement/cancel-movement-response.schema.json'
)

describe('Feature: Cancel movement response', () => {
  const body = {
    data: { movementId: '25HRA0B2', revision: 1 },
    validation: { warnings: [] }
  }

  test('a response with the movementId, its revision and no warnings is accepted', () => {
    expect(validateAjv(body).valid).toBe(true)
  })

  test('a response is rejected when data is missing', () => {
    expect(validateAjv({ validation: { warnings: [] } }).valid).toBe(false)
  })

  test('a response is rejected when validation is missing', () => {
    expect(validateAjv({ data: body.data }).valid).toBe(false)
  })

  test('a response is rejected when movementId is missing', () => {
    expect(validateAjv({ ...body, data: { revision: 1 } }).valid).toBe(false)
  })

  test('a response is rejected when revision is missing', () => {
    expect(
      validateAjv({ ...body, data: { movementId: '25HRA0B2' } }).valid
    ).toBe(false)
  })

  test('a response is rejected when revision is negative', () => {
    expect(
      validateAjv({ ...body, data: { ...body.data, revision: -1 } }).valid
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
