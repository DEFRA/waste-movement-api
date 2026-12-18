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

  test('a Receipt of waste received with no Delivery ID, with its time alone, is accepted', () => {
    expect(validateAjv({ receiptDateTime }).valid).toBe(true)
  })

  test('is rejected when receiptDateTime is missing', () => {
    const { receiptDateTime: _, ...rest } = receipt
    expect(validateAjv(rest).valid).toBe(false)
  })

  test.each(['receiver', 'carrier', 'supportingReferences'])(
    'is rejected when it has %s',
    (field) => {
      expect(validateAjv({ ...receipt, [field]: {} }).valid).toBe(false)
    }
  )
})
