import {
  collectionDateTime,
  collectionSite,
  carrier,
  receiver,
  validatorFor,
  wasteItem
} from '../test-helpers.js'

const validateAjv = validatorFor('movement/get-movement-response.schema.json')

describe('Feature: Get movement response', () => {
  const body = {
    data: {
      producer: { wasteSource: 'HOUSEHOLD' },
      collectionDateTime,
      collectionSite,
      intendedCarriers: [carrier],
      intendedReceivers: [receiver],
      wasteItems: [wasteItem]
    },
    meta: {
      movementId: '25HRA0B2',
      revision: 0,
      createdAt: '2026-01-15T09:31:02.000Z',
      updatedAt: '2026-01-15T09:31:02.000Z'
    }
  }

  test('a response with the Movement as sent and its version is accepted', () => {
    expect(validateAjv(body).valid).toBe(true)
  })

  test('a response is rejected when data is not a whole Movement', () => {
    const { wasteItems, ...withoutWasteItems } = body.data
    expect(validateAjv({ ...body, data: withoutWasteItems }).valid).toBe(false)
  })

  test('a response is rejected when meta is missing', () => {
    expect(validateAjv({ data: body.data }).valid).toBe(false)
  })

  test.each(['movementId', 'revision', 'createdAt', 'updatedAt'])(
    'a response is rejected when meta.%s is missing',
    (field) => {
      const { [field]: _, ...meta } = body.meta
      expect(validateAjv({ ...body, meta }).valid).toBe(false)
    }
  )

  test('a response is rejected when the revision is negative', () => {
    expect(
      validateAjv({ ...body, meta: { ...body.meta, revision: -1 } }).valid
    ).toBe(false)
  })

  test('a response is rejected when the revision is not a whole number', () => {
    expect(
      validateAjv({ ...body, meta: { ...body.meta, revision: 1.5 } }).valid
    ).toBe(false)
  })

  test('a response is rejected when updatedAt is not a date-time', () => {
    expect(
      validateAjv({ ...body, meta: { ...body.meta, updatedAt: 'yesterday' } })
        .valid
    ).toBe(false)
  })

  test('a response is rejected when it has an extra property', () => {
    expect(validateAjv({ ...body, validation: { warnings: [] } }).valid).toBe(
      false
    )
  })

  test('a response is rejected when meta has an extra property', () => {
    expect(
      validateAjv({ ...body, meta: { ...body.meta, extra: 1 } }).valid
    ).toBe(false)
  })
})
