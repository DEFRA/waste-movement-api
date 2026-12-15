import { deliveryDateTime, validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('info/movement-details-delivery.schema.json')

describe('Feature: Movement details delivery', () => {
  const delivery = {
    deliveryId: '25KMT4Z9',
    wasteType: 'NON_HAZARDOUS',
    deliveryDateTime,
    movementCount: 0
  }

  test('a Delivery is accepted', () => {
    expect(validateAjv(delivery).valid).toBe(true)
  })

  test.each(['deliveryId', 'wasteType', 'deliveryDateTime', 'movementCount'])(
    'is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = delivery
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test('is rejected when movementCount is negative', () => {
    expect(validateAjv({ ...delivery, movementCount: -1 }).valid).toBe(false)
  })

  test('is rejected when it lists the other Movement IDs', () => {
    expect(validateAjv({ ...delivery, movementIds: ['25HRA0B2'] }).valid).toBe(
      false
    )
  })
})
