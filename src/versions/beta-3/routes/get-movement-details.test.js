import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import { forwardedHeaders } from '#test/data/organisation-headers.js'
import {
  consignmentNote,
  deliveryDateTime,
  hazardousWasteItem,
  physicalDetails,
  treatment,
  wasteItem
} from '../schemas/test-helpers.js'
import {
  collectionPayload,
  movementPayload,
  receiptPayload,
  storeCancelledDelivery,
  storeCancelledMovement,
  storeCollection,
  storeCollectionCancellation,
  storeCollectionUpdate,
  storeDelivery,
  storeMovementUpdate,
  storeMovements,
  storeReceipt,
  storeReceiptCancellation,
  storeUndocumentedReceipt
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const traceId = 'get-movement-details-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const specialHandlingRequirements = 'Handle with care and keep upright.'

// A hazardous Movement with every detail the lookup returns
const fullMovementPayload = {
  ...movementPayload,
  wasteItems: [hazardousWasteItem, wasteItem],
  consignmentNote,
  specialHandlingRequirements
}

// What a Movement created with movementPayload returns, before anything else
// happens to it
const createdDetails = (movementId = goodMovementId) => ({
  movementId,
  isCancelled: false,
  collectionDateTime: movementPayload.collectionDateTime,
  wasteItems: [wasteItem],
  cancelledCollections: [],
  deliveries: [],
  cancelledReceipts: []
})

const test = routeTest.extend({
  // Requests a Movement's details. Background: they are authenticated and
  // have a valid API Code.
  getDetails: async ({ server }, use) => {
    await use((movementId = goodMovementId, headers = forwardedHeaders) =>
      server.inject({
        method: 'GET',
        url: `/${apiVersion}/info/movement-details/${movementId}`,
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...headers
        }
      })
    )
  }
})

describe(`get movement details Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      [
        'movements',
        'collections',
        'deliveries',
        'receipts',
        'requests',
        'history'
      ].map((name) => server.db.collection(collectionName(name)).deleteMany({}))
    )
  test.beforeEach(clearStored)
  test.afterEach(clearStored)

  describe('Feature: Looking up a Movement’s journey', () => {
    describe('Scenario: A Movement that has only been created', () => {
      test('returns what was planned, with no Collection, Deliveries or Receipts', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload
        })

        const { statusCode, result, headers } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(headers['x-request-id']).toEqual(traceId)
        expect(result).toEqual({ data: createdDetails() })
      })
    })

    describe('Scenario: A Movement through its whole journey', () => {
      test('returns its Collection, Delivery and Receipt, and those cancelled on the way', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: fullMovementPayload
        })

        const firstCollection = {
          ...collectionPayload,
          collectionDateTime: '2026-01-15T09:45:00Z',
          specialHandlingRequirements: 'Keep dry.'
        }
        await storeCollection(server, goodMovementId, {
          payload: firstCollection
        })
        const cancelledCollection = await storeCollectionCancellation(
          server,
          goodMovementId
        )
        await storeCollection(server, goodMovementId)

        await storeDelivery(server, '25KMT4Z9', [
          goodMovementId,
          '25HRA0B3',
          '25HRA0B4'
        ])

        const firstReceipt = {
          ...receiptPayload,
          receiptDateTime: '2026-01-15T14:30:00Z'
        }
        await storeReceipt(server, '25KMT4Z9', { payload: firstReceipt })
        const cancelledReceipt = await storeReceiptCancellation(
          server,
          '25KMT4Z9'
        )
        await storeReceipt(server, '25KMT4Z9')

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result).toEqual({
          data: {
            movementId: goodMovementId,
            isCancelled: false,
            collectionDateTime: fullMovementPayload.collectionDateTime,
            specialHandlingRequirements,
            wasteItems: [hazardousWasteItem, wasteItem],
            consignmentNote,
            collection: {
              collectionDateTime: collectionPayload.collectionDateTime,
              isDutyOfCareConfirmed: true
            },
            cancelledCollections: [
              {
                collectionDateTime: '2026-01-15T09:45:00Z',
                isDutyOfCareConfirmed: true,
                specialHandlingRequirements: 'Keep dry.',
                cancelledDateTime: cancelledCollection.updatedAt.toISOString()
              }
            ],
            deliveries: [
              {
                deliveryId: '25KMT4Z9',
                wasteType: 'NON_HAZARDOUS',
                deliveryDateTime,
                movementCount: 2
              }
            ],
            receipt: {
              receiptDateTime: receiptPayload.receiptDateTime,
              physicalDetails,
              treatments: [treatment]
            },
            cancelledReceipts: [
              {
                receiptDateTime: '2026-01-15T14:30:00Z',
                physicalDetails,
                treatments: [treatment],
                cancelledDateTime: cancelledReceipt.updatedAt.toISOString()
              }
            ]
          }
        })
      })

      test('returns the latest version of each after a correction', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload
        })
        await storeMovementUpdate(server, goodMovementId, {
          ...movementPayload,
          collectionDateTime: '2026-01-16T08:00:00Z'
        })
        await storeCollection(server, goodMovementId)
        await storeCollectionUpdate(server, goodMovementId, {
          ...collectionPayload,
          collectionDateTime: '2026-01-16T08:20:00Z'
        })

        const { result } = await getDetails()

        expect(result.data.collectionDateTime).toEqual('2026-01-16T08:00:00Z')
        expect(result.data.collection.collectionDateTime).toEqual(
          '2026-01-16T08:20:00Z'
        )
      })
    })

    describe('Scenario: A hazardous Movement is returned with its consignment note code', () => {
      test('returns the reason for no consignment note code, when given instead of a code', async ({
        server,
        getDetails
      }) => {
        const reasonForNoCode = 'Carrier did not provide a consignment note'
        await storeMovements(server, [goodMovementId], {
          payload: {
            ...movementPayload,
            wasteItems: [hazardousWasteItem],
            consignmentNote: { reasonForNoCode }
          }
        })

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result).toEqual({
          data: {
            ...createdDetails(),
            wasteItems: [hazardousWasteItem],
            consignmentNote: { reasonForNoCode }
          }
        })
      })
    })

    describe('Scenario: A Movement delivered alone', () => {
      test('returns a movementCount of 0', async ({ server, getDetails }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload
        })
        await storeDelivery(server, goodMovementId, [goodMovementId])

        const { result } = await getDetails()

        expect(result.data.deliveries).toEqual([
          {
            deliveryId: goodMovementId,
            wasteType: 'NON_HAZARDOUS',
            deliveryDateTime,
            movementCount: 0
          }
        ])
      })
    })

    describe('Scenario: A Collection or Receipt cancelled and not recorded again', () => {
      test('returns no current Collection or Receipt, only the cancelled ones', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload
        })
        await storeCollection(server, goodMovementId)
        await storeCollectionCancellation(server, goodMovementId)
        await storeDelivery(server, '25KMT4Z9', [goodMovementId])
        await storeReceipt(server, '25KMT4Z9')
        await storeReceiptCancellation(server, '25KMT4Z9')

        const { result } = await getDetails()

        expect(result.data).not.toHaveProperty('collection')
        expect(result.data).not.toHaveProperty('receipt')
        expect(result.data.cancelledCollections).toHaveLength(1)
        expect(result.data.cancelledReceipts).toHaveLength(1)
      })
    })

    describe('Scenario: A cancelled Delivery', () => {
      test('leaves out the cancelled Delivery and its Receipt', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload
        })
        await storeCancelledDelivery(server, '25KMT4Z9', [goodMovementId])
        await storeReceipt(server, '25KMT4Z9')

        const { result } = await getDetails()

        expect(result).toEqual({ data: createdDetails() })
      })
    })

    describe('Scenario: Another Movement’s journey is not included', () => {
      test('leaves out the Collections and Receipts of other Movements and Deliveries', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [goodMovementId, '25HRA0B3'], {
          payload: movementPayload
        })
        await storeCollection(server, '25HRA0B3')
        await storeCollectionCancellation(server, '25HRA0B3')
        await storeDelivery(server, '25KMT4Z9', ['25HRA0B3'])
        await storeReceipt(server, '25KMT4Z9')
        await storeReceiptCancellation(server, '25KMT4Z9')
        await storeUndocumentedReceipt(server, '25UND0C1')

        const { result } = await getDetails()

        expect(result).toEqual({ data: createdDetails() })
      })
    })

    describe('Scenario: A cancelled Movement', () => {
      test('returns it as usual, as it was when cancelled, marked cancelled', async ({
        server,
        getDetails
      }) => {
        await storeCancelledMovement(server, goodMovementId, {
          payload: movementPayload
        })

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data).toEqual({ ...createdDetails(), isCancelled: true })
      })
    })

    describe('Scenario: Any organisation’s Movement', () => {
      test('returns a Movement another organisation created', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload,
          orgId: otherOrganisationId
        })
        await storeCollection(server, goodMovementId, {
          orgId: otherOrganisationId
        })

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data.movementId).toEqual(goodMovementId)
        expect(result.data.collection).toBeDefined()
      })
    })

    describe('Scenario: A Movement ID that has not been issued', () => {
      test('returns a 404, saying the Movement ID is not recognised', async ({
        getDetails
      }) => {
        const { statusCode, result } = await getDetails('25HRA0B9')

        expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
        expect(result).toEqual({
          type: `${expectedTypeBase}not-found`,
          title: 'Not Found',
          detail: 'Movement ID not recognised: 25HRA0B9',
          instance: `/${apiVersion}/info/movement-details/25HRA0B9`,
          requestId: traceId
        })
      })
    })
  })

  test('returns a 400 when the movementId is not in the ID format', async ({
    getDetails
  }) => {
    const { statusCode, result } = await getDetails('NONEXISTENT')

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      expect.objectContaining({ pointer: '/movementId' })
    ])
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    getDetails
  }) => {
    const getMovementRecordSpy = vi.spyOn(
      version.movements,
      'getMovementRecord'
    )

    const { statusCode, result } = await getDetails(goodMovementId, {})

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
    expect(getMovementRecordSpy).toHaveBeenCalledTimes(0)
  })

  test('returns a 500 when looking up the Movement fails', async ({
    getDetails
  }) => {
    vi.spyOn(version.movements, 'getMovementRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await getDetails()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the request that created the Movement is missing', async ({
    server,
    getDetails
  }) => {
    await storeMovements(server, [goodMovementId], { payload: movementPayload })
    await server.db.collection(collectionName('requests')).deleteMany({})

    const { statusCode } = await getDetails()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the request that recorded a Delivery is missing', async ({
    server,
    getDetails
  }) => {
    await storeMovements(server, [goodMovementId], { payload: movementPayload })
    await storeDelivery(server, '25KMT4Z9', [goodMovementId])
    await server.db
      .collection(collectionName('requests'))
      .deleteMany({ path: '/beta-3/deliveries' })

    const { statusCode } = await getDetails()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server,
    getDetails
  }) => {
    await storeMovements(server, [goodMovementId], { payload: movementPayload })
    breakNextResponse(server, (body) => ({ ...body, meta: {} }))

    const { statusCode } = await getDetails()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'GET',
      url: `/${apiVersion}/info/movement-details/${goodMovementId}`,
      headers: forwardedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
