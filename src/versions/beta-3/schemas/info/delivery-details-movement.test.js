import { consignmentNote, validatorFor, wasteItem } from '../test-helpers.js'

const validateAjv = validatorFor('info/delivery-details-movement.schema.json')

const movement = {
  collection: { status: 'PLANNED', collectionDateTime: '2026-01-15T09:30:00Z' },
  specialHandlingRequirements: {
    atCreation: 'Handle with care and keep upright.',
    atCollection: 'Keep dry.'
  },
  wasteItems: [wasteItem],
  consignmentNote
}

describe('Feature: Delivery details movement', () => {
  test('a Movement with its collection, handling, waste items and consignment note is accepted', () => {
    expect(validateAjv(movement).valid).toBe(true)
  })

  test('a Movement with its collection and waste items alone is accepted', () => {
    const { collection, wasteItems } = movement
    expect(validateAjv({ collection, wasteItems }).valid).toBe(true)
  })

  test('a consignment note with a reason for no code is accepted', () => {
    expect(
      validateAjv({
        ...movement,
        consignmentNote: { reasonForNoCode: 'Carrier did not provide one' }
      }).valid
    ).toBe(true)
  })

  test.each(['atCreation', 'atCollection'])(
    'special handling requirements are accepted without %s',
    (field) => {
      const { [field]: _, ...rest } = movement.specialHandlingRequirements
      expect(
        validateAjv({ ...movement, specialHandlingRequirements: rest }).valid
      ).toBe(true)
    }
  )

  test('is rejected when collection is missing', () => {
    const { collection: _, ...rest } = movement
    expect(validateAjv(rest).valid).toBe(false)
  })

  test('is rejected when wasteItems is missing or empty', () => {
    const { wasteItems: _, ...rest } = movement
    expect(validateAjv(rest).valid).toBe(false)
    expect(validateAjv({ ...movement, wasteItems: [] }).valid).toBe(false)
  })

  test('is rejected when it has a Movement ID', () => {
    expect(validateAjv({ ...movement, movementId: '25HRA0B2' }).valid).toBe(
      false
    )
  })
})
