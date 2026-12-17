import {
  carrier,
  deliveryDateTime,
  deliverySite,
  supportingReference,
  validatorFor
} from '../test-helpers.js'

const validateAjv = validatorFor('delivery/haz-delivery.schema.json')

// The shared fields' own rules are covered by record-delivery-request.test.js
// and the common schemas' tests: these confirm the $ref wiring is live and
// what a hazardous Delivery's body leaves out.
describe('Feature: Schema - the Delivery of a hazardous Movement', () => {
  const payload = { carrier, deliveryDateTime, deliverySite }

  test('a valid payload is accepted', () => {
    expect(validateAjv(payload).valid).toBe(true)
  })

  test('supportingReferences is accepted', () => {
    expect(
      validateAjv({ ...payload, supportingReferences: [supportingReference] })
        .valid
    ).toBe(true)
  })

  test('carrier is required', () => {
    const { carrier: _omitted, ...rest } = payload
    expect(validateAjv(rest).valid).toBe(false)
  })

  test('an invalid carrier is rejected', () => {
    const { organisationName, ...invalidCarrier } = carrier
    expect(validateAjv({ ...payload, carrier: invalidCarrier }).valid).toBe(
      false
    )
  })

  // The Movement is named in the path, so it can't be given in the body too.
  test('movementIds is rejected', () => {
    expect(validateAjv({ ...payload, movementIds: ['25HRA0B2'] }).valid).toBe(
      false
    )
  })

  test('an additional property is rejected', () => {
    expect(validateAjv({ ...payload, extra: 'not allowed' }).valid).toBe(false)
  })
})
