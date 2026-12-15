import {
  physicalDetails,
  receiptDateTime,
  treatment,
  validatorFor
} from '../test-helpers.js'

const validateAjv = validatorFor('info/movement-details-receipt.schema.json')

describe('Feature: Movement details receipt', () => {
  const receipt = { receiptDateTime, physicalDetails, treatments: [treatment] }

  test('a Receipt is accepted', () => {
    expect(validateAjv(receipt).valid).toBe(true)
  })

  test('a cancelled Receipt is accepted', () => {
    expect(
      validateAjv({ ...receipt, cancelledDateTime: '2026-01-15T14:40:02.120Z' })
        .valid
    ).toBe(true)
  })

  test.each(['receiptDateTime', 'physicalDetails', 'treatments'])(
    'is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = receipt
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test('is rejected when it has an extra property', () => {
    expect(validateAjv({ ...receipt, carrier: {} }).valid).toBe(false)
  })
})
