import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor(
  'info/get-movement-details-response.schema.json'
)

const examples = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      'get-movement-details-response.examples.json'
    ),
    'utf8'
  )
)

describe('Feature: Get movement details response', () => {
  const body = examples.fullJourney.value

  test('a response with the Movement’s journey is accepted', () => {
    expect(validateAjv(body).valid).toBe(true)
  })

  test('a response is rejected when data is missing', () => {
    expect(validateAjv({}).valid).toBe(false)
  })

  test('a response is rejected when data is not valid Movement details', () => {
    expect(validateAjv({ data: {} }).valid).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    expect(validateAjv({ ...body, meta: { revision: 1 } }).valid).toBe(false)
  })
})
