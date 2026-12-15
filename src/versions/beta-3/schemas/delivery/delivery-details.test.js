import {
  carrier,
  deliveryDateTime,
  deliverySite,
  supportingReference,
  validatorFor
} from '../test-helpers.js'

const validateAjv = validatorFor('delivery/delivery-details.schema.json')

// Each field's own rules are covered by record-delivery-request.test.js and
// the common schemas' tests: these cover what the shared fields require.
describe('Feature: Schema - the details every Delivery is recorded with', () => {
  const details = { carrier, deliveryDateTime, deliverySite }

  test('the required fields are accepted', () => {
    expect(validateAjv(details).valid).toBe(true)
  })

  test('supportingReferences is accepted', () => {
    expect(
      validateAjv({ ...details, supportingReferences: [supportingReference] })
        .valid
    ).toBe(true)
  })

  test.each(['carrier', 'deliveryDateTime', 'deliverySite'])(
    '%s is required',
    (field) => {
      const { [field]: _omitted, ...payload } = details
      const { valid, errors } = validateAjv(payload)

      expect(valid).toBe(false)
      expect(errors).toContainEqual(
        expect.objectContaining({
          keyword: 'required',
          params: { missingProperty: field }
        })
      )
    }
  )
})
