import {
  carrier,
  deliveryDateTime,
  deliverySite,
  validatorFor
} from '../test-helpers.js'

const validateAjv = validatorFor('delivery/get-delivery-response.schema.json')

describe('Feature: Get delivery response', () => {
  const meta = {
    revision: 1,
    createdAt: '2026-09-15T12:20:41.512Z',
    updatedAt: '2026-09-15T12:20:41.512Z'
  }
  const data = {
    deliveryId: '25KMT4Z9',
    movementIds: ['25HRA0B2', '25HRA0B3'],
    wasteType: 'NON_HAZARDOUS',
    carrier,
    deliveryDateTime,
    deliverySite
  }

  test('a non-hazardous Delivery is accepted', () => {
    expect(validateAjv({ data, meta }).valid).toBe(true)
  })

  test("a hazardous Delivery under its Movement's ID is accepted", () => {
    const hazardous = {
      ...data,
      deliveryId: '25HRZ9X7',
      movementIds: ['25HRZ9X7'],
      wasteType: 'HAZARDOUS'
    }
    expect(validateAjv({ data: hazardous, meta }).valid).toBe(true)
  })

  test.each(['deliveryId', 'movementIds', 'wasteType', 'carrier'])(
    'a response is rejected when data has no %s',
    (field) => {
      const { [field]: _omitted, ...rest } = data
      expect(validateAjv({ data: rest, meta }).valid).toBe(false)
    }
  )

  test('a response is rejected when the Delivery covers no Movements', () => {
    expect(
      validateAjv({ data: { ...data, movementIds: [] }, meta }).valid
    ).toBe(false)
  })

  test('a response is rejected when wasteType is unknown', () => {
    expect(
      validateAjv({ data: { ...data, wasteType: 'INERT' }, meta }).valid
    ).toBe(false)
  })

  test('a response is rejected when meta is missing', () => {
    expect(validateAjv({ data }).valid).toBe(false)
  })

  test('a response is rejected when data has an extra property', () => {
    expect(validateAjv({ data: { ...data, extra: 1 }, meta }).valid).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    expect(validateAjv({ data, meta, extra: 1 }).valid).toBe(false)
  })
})
