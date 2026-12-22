import {
  physicalDetails,
  receiptDateTime,
  treatment,
  validatorFor
} from '../test-helpers.js'

const validateAjv = validatorFor('info/delivery-details-receipt.schema.json')

const receipt = { receiptDateTime, physicalDetails, treatments: [treatment] }

describe('Feature: Delivery details receipt', () => {
  test('a Receipt with what was received and how it was treated is accepted', () => {
    expect(validateAjv(receipt).valid).toBe(true)
  })

  test.each(['receiptDateTime', 'physicalDetails', 'treatments'])(
    'is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = receipt
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test.each(['receiver', 'carrier', 'supportingReferences'])(
    'is rejected when it has %s',
    (field) => {
      expect(validateAjv({ ...receipt, [field]: {} }).valid).toBe(false)
    }
  )
})
