import { readFileSync } from 'node:fs'
import path from 'node:path'
import { consignmentNote, longText, validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('info/movement-details.schema.json')

const examples = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      'get-movement-details-response.examples.json'
    ),
    'utf8'
  )
)
const full = examples.fullJourney.value.data
const created = examples.created.value.data

describe('Feature: Movement details', () => {
  test('a whole journey is accepted', () => {
    expect(validateAjv(full).valid).toBe(true)
  })

  test('a Movement only created, with empty lists, is accepted', () => {
    expect(validateAjv(created).valid).toBe(true)
  })

  test.each([
    'movementId',
    'isCancelled',
    'collectionDateTime',
    'wasteItems',
    'cancelledCollections',
    'deliveries',
    'cancelledReceipts'
  ])('is rejected when %s is missing', (field) => {
    const { [field]: _, ...rest } = full
    expect(validateAjv(rest).valid).toBe(false)
  })

  test('is rejected when it has no waste items', () => {
    expect(validateAjv({ ...full, wasteItems: [] }).valid).toBe(false)
  })

  test('is rejected when a waste item has treatments', () => {
    const [item] = full.wasteItems
    expect(
      validateAjv({ ...full, wasteItems: [{ ...item, treatments: [] }] }).valid
    ).toBe(false)
  })

  test('accepts a consignment note with a reason for no code', () => {
    expect(
      validateAjv({
        ...full,
        consignmentNote: { reasonForNoCode: 'Not provided' }
      }).valid
    ).toBe(true)
  })

  test('is rejected when the consignment note has both a code and a reason', () => {
    expect(
      validateAjv({
        ...full,
        consignmentNote: { ...consignmentNote, reasonForNoCode: 'Not provided' }
      }).valid
    ).toBe(false)
  })

  test('accepts a consignment note code', () => {
    expect(validateAjv({ ...full, consignmentNote }).valid).toBe(true)
  })

  test('is rejected when special handling requirements are too long', () => {
    expect(
      validateAjv({
        ...full,
        specialHandlingRequirements: 'a'.repeat(longText + 1)
      }).valid
    ).toBe(false)
  })

  test('is rejected when a cancelled Collection has no cancelledDateTime', () => {
    const [{ cancelledDateTime: _, ...collection }] = full.cancelledCollections
    expect(
      validateAjv({ ...full, cancelledCollections: [collection] }).valid
    ).toBe(false)
  })

  test('is rejected when a cancelled Receipt has no cancelledDateTime', () => {
    const [{ cancelledDateTime: _, ...receipt }] = full.cancelledReceipts
    expect(validateAjv({ ...full, cancelledReceipts: [receipt] }).valid).toBe(
      false
    )
  })

  test('is rejected when it has an extra property', () => {
    expect(validateAjv({ ...full, movementIds: [] }).valid).toBe(false)
  })
})
