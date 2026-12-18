import { collectionDateTime, validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('info/movement-details-collection.schema.json')

describe('Feature: Movement details collection', () => {
  const collection = { collectionDateTime, isDutyOfCareConfirmed: true }

  test('a Collection is accepted', () => {
    expect(validateAjv(collection).valid).toBe(true)
  })

  test('a cancelled Collection, with its handling requirements, is accepted', () => {
    expect(
      validateAjv({
        ...collection,
        specialHandlingRequirements: 'Keep upright.',
        cancelledDateTime: '2026-01-15T10:05:12.418Z'
      }).valid
    ).toBe(true)
  })

  test.each(['collectionDateTime', 'isDutyOfCareConfirmed'])(
    'is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = collection
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test('is rejected when it has an extra property', () => {
    expect(validateAjv({ ...collection, carrier: {} }).valid).toBe(false)
  })
})
