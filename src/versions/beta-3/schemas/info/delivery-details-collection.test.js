import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('info/delivery-details-collection.schema.json')

const collection = {
  status: 'CONFIRMED',
  collectionDateTime: '2026-01-15T10:15:00Z'
}

describe('Feature: Delivery details collection', () => {
  test.each(['CONFIRMED', 'PLANNED'])(
    'a %s collection is accepted',
    (status) => {
      expect(validateAjv({ ...collection, status }).valid).toBe(true)
    }
  )

  test('is rejected with any other status', () => {
    expect(validateAjv({ ...collection, status: 'CANCELLED' }).valid).toBe(
      false
    )
  })

  test.each(['status', 'collectionDateTime'])(
    'is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = collection
      expect(validateAjv(rest).valid).toBe(false)
    }
  )
})
