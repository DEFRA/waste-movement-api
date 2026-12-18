import { readFileSync } from 'node:fs'
import path from 'node:path'
import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('info/delivery-details.schema.json')

const examples = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      'get-delivery-details-response.examples.json'
    ),
    'utf8'
  )
)

const details = examples.nonHazardous.value.data

describe('Feature: Delivery details', () => {
  test('a Delivery with its Movements and Receipt is accepted', () => {
    expect(validateAjv(details).valid).toBe(true)
  })

  test.each(['deliveryDateTime', 'receipt'])(
    'is accepted without %s',
    (field) => {
      const { [field]: _, ...rest } = details
      expect(validateAjv(rest).valid).toBe(true)
    }
  )

  test.each(['deliveryId', 'wasteType', 'movements'])(
    'is rejected when %s is missing',
    (field) => {
      const { [field]: _, ...rest } = details
      expect(validateAjv(rest).valid).toBe(false)
    }
  )

  test('is rejected with no Movements', () => {
    expect(validateAjv({ ...details, movements: [] }).valid).toBe(false)
  })

  test.each(['movementIds', 'receiver', 'carrier'])(
    'is rejected when it has %s',
    (field) => {
      expect(validateAjv({ ...details, [field]: [] }).valid).toBe(false)
    }
  )
})
