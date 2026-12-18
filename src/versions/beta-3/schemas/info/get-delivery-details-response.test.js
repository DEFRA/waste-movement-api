import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'info/get-delivery-details-response.schema.json'
)

const examples = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      'get-delivery-details-response.examples.json'
    ),
    'utf8'
  )
)

describe('Feature: Get delivery details response', () => {
  test.each(Object.keys(examples))('the %s example is accepted', (name) => {
    expect(validateAjv(examples[name].value).valid).toBe(true)
  })

  test('a response is rejected when data is missing', () => {
    expect(validateAjv({}).valid).toBe(false)
  })

  test('a response is rejected when data is not valid Delivery details', () => {
    expect(validateAjv({ data: {} }).valid).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    const body = examples.nonHazardous.value
    expect(validateAjv({ ...body, meta: { revision: 1 } }).valid).toBe(false)
  })
})
