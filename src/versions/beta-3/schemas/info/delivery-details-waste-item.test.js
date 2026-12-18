import { treatment, validatorFor, wasteItem } from '../test-helpers.js'

const validateAjv = validatorFor('info/delivery-details-waste-item.schema.json')

describe('Feature: Delivery details waste item', () => {
  test('a waste item with its classification and physical details is accepted', () => {
    expect(validateAjv(wasteItem).valid).toBe(true)
  })

  test('a waste item received with no Delivery ID, with its treatments, is accepted', () => {
    expect(validateAjv({ ...wasteItem, treatments: [treatment] }).valid).toBe(
      true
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
