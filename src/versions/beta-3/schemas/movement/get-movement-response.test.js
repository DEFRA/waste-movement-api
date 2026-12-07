import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('movement/get-movement-response.schema.json')

// A valid Movement: the first example of the request that records it
const examples = JSON.parse(
  readFileSync(path.join(import.meta.dirname, 'movement.examples.json'), 'utf8')
)

describe('Feature: Get movement response', () => {
  const [{ value: data }] = Object.values(examples)
  const meta = {
    revision: 1,
    createdAt: '2026-01-15T09:31:02.418Z',
    updatedAt: '2026-01-15T09:31:02.418Z'
  }
  const body = { data, meta }

  test('a response with the Movement and its meta is accepted', () => {
    expect(validateAjv(body).valid).toBe(true)
  })

  test.each(['data', 'meta'])(
    'a response is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = body
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test('a response is rejected when data is not a valid Movement', () => {
    expect(validateAjv({ ...body, data: {} }).valid).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    expect(validateAjv({ ...body, validation: { warnings: [] } }).valid).toBe(
      false
    )
  })
})
