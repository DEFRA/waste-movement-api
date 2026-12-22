import { treatment, validatorFor, wasteItem } from '../test-helpers.js'

const validateAjv = validatorFor('info/delivery-details-waste-item.schema.json')

describe('Feature: Delivery details waste item', () => {
  test('a waste item with its classification and physical details is accepted', () => {
    expect(validateAjv(wasteItem).valid).toBe(true)
  })

  test('is rejected when it has treatments', () => {
    expect(validateAjv({ ...wasteItem, treatments: [treatment] }).valid).toBe(
      false
    )
  })

  test.each(['classification', 'physicalDetails'])(
    'is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = wasteItem
      expect(validateAjv(rest).valid).toBe(false)
    }
  )
})
