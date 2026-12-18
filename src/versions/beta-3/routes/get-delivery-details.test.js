import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import { forwardedHeaders } from '#test/data/organisation-headers.js'
import {
  collectionDateTime,
  consignmentNote,
  deliveryDateTime,
  hazardousWasteItem,
  physicalDetails,
  receiptDateTime,
  treatment,
  wasteItem
} from '../schemas/test-helpers.js'
import {
  collectionPayload,
  movementPayload,
  receiptPayload,
  storeCancelledMovement,
  storeCollection,
  storeCollectionCancellation,
  storeDelivery,
  storeMovements,
  storeReceipt,
  storeReceiptCancellation,
  storeUndocumentedReceipt,
  storeUndocumentedReceiptCancellation,
  undocumentedReceiptPayload
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const traceId = 'get-delivery-details-trace-id-123'
const deliveryId = '25KMT4Z9'
const firstMovementId = '25HRA0B2'
const secondMovementId = '25HRA0B3'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

// A Movement as its Delivery shows it, before it is collected
const plannedMovement = (wasteItems = [wasteItem]) => ({
  collection: { status: 'PLANNED', collectionDateTime },
  wasteItems
})

const test = routeTest.extend({
  // Looks up a Delivery by its Delivery ID. Background: they are
  // authenticated and have a valid API Code.
  getDetails: async ({ server }, use) => {
    await use((id = deliveryId, headers = forwardedHeaders) =>
      server.inject({
        method: 'GET',
        url: `/${apiVersion}/info/delivery-details/${id}`,
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...headers
        }
      })
    )
  },

  // Two non-hazardous Movements created and delivered together
  storeTwoMovementDelivery: async ({ server }, use) => {
    await use(async (options = {}) => {
      await storeMovements(server, [firstMovementId, secondMovementId], {
        payload: movementPayload,
        ...options
      })
      await storeDelivery(server, deliveryId, [
        firstMovementId,
        secondMovementId
      ])
    })
  }
})

describe(`get delivery details Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      [
        'movements',
        'collections',
        'deliveries',
        'receipts',
        'undocumented-receipts',
        'requests',
        'history'
      ].map((name) => server.db.collection(collectionName(name)).deleteMany({}))
    )
  test.beforeEach(clearStored)
  test.afterEach(clearStored)

  describe('Feature: Looking up a Delivery by its Delivery ID', () => {
    describe('Scenario: A Delivery is returned with the waste grouped by the Movement it came from', () => {
      test('shows when it was delivered and each Movement’s waste as a group, without the Movement IDs', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [firstMovementId], {
          payload: movementPayload
        })
        await storeMovements(server, [secondMovementId], {
          payload: {
            ...movementPayload,
            wasteItems: [hazardousWasteItem, wasteItem]
          }
        })
        await storeDelivery(server, deliveryId, [
          firstMovementId,
          secondMovementId
        ])

        const { statusCode, result, headers } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(headers['x-request-id']).toEqual(traceId)
        expect(result).toEqual({
          data: {
            deliveryId,
            wasteType: 'NON_HAZARDOUS',
            deliveryDateTime,
            movements: [
              plannedMovement(),
              plannedMovement([hazardousWasteItem, wasteItem])
            ]
          }
        })
        expect(JSON.stringify(result)).not.toContain(firstMovementId)
        expect(JSON.stringify(result)).not.toContain(secondMovementId)
      })

      test('returns the Movements in the same order every time', async ({
        storeTwoMovementDelivery,
        server,
        getDetails
      }) => {
        await storeTwoMovementDelivery()
        // Only the first is collected, so the two can be told apart
        await storeCollection(server, firstMovementId)

        const first = await getDetails()
        const second = await getDetails()

        expect(
          first.result.data.movements.map(({ collection }) => collection.status)
        ).toEqual(['CONFIRMED', 'PLANNED'])
        expect(second.result.data.movements).toEqual(
          first.result.data.movements
        )
      })

      test('returns any organisation’s Delivery', async ({
        storeTwoMovementDelivery,
        getDetails
      }) => {
        await storeTwoMovementDelivery({ orgId: otherOrganisationId })

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data.movements).toHaveLength(2)
      })
    })

    describe('Scenario Outline: A Delivery shows whether each Movement’s collection is confirmed or planned', () => {
      test('Example: has been recorded: confirmed with the actual collection time', async ({
        storeTwoMovementDelivery,
        server,
        getDetails
      }) => {
        await storeTwoMovementDelivery()
        await storeCollection(server, firstMovementId, {
          payload: {
            ...collectionPayload,
            collectionDateTime: '2026-01-15T10:15:00Z'
          }
        })

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data.movements[0].collection).toEqual({
          status: 'CONFIRMED',
          collectionDateTime: '2026-01-15T10:15:00Z'
        })
      })

      test('Example: has not been recorded: planned with the planned collection time', async ({
        storeTwoMovementDelivery,
        getDetails
      }) => {
        await storeTwoMovementDelivery()

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data.movements[0].collection).toEqual({
          status: 'PLANNED',
          collectionDateTime
        })
      })

      test('a cancelled Collection is shown as planned', async ({
        storeTwoMovementDelivery,
        server,
        getDetails
      }) => {
        await storeTwoMovementDelivery()
        await storeCollection(server, firstMovementId)
        await storeCollectionCancellation(server, firstMovementId)

        const { result } = await getDetails()

        expect(result.data.movements[0].collection.status).toEqual('PLANNED')
      })
    })

    describe('Scenario: A Delivery is returned with special handling requirements from before and after collection', () => {
      test('shows both sets for an anonymised Movement', async ({
        storeTwoMovementDelivery,
        server,
        getDetails
      }) => {
        await storeTwoMovementDelivery({
          payload: {
            ...movementPayload,
            specialHandlingRequirements: 'Handle with care and keep upright.'
          }
        })
        await storeCollection(server, firstMovementId, {
          payload: {
            ...collectionPayload,
            specialHandlingRequirements: 'Keep dry.'
          }
        })

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(
          result.data.movements.map(
            ({ specialHandlingRequirements }) => specialHandlingRequirements
          )
        ).toEqual([
          {
            atCreation: 'Handle with care and keep upright.',
            atCollection: 'Keep dry.'
          },
          { atCreation: 'Handle with care and keep upright.' }
        ])
      })

      test('leaves them out when none were given', async ({
        storeTwoMovementDelivery,
        getDetails
      }) => {
        await storeTwoMovementDelivery()

        const { result } = await getDetails()

        expect(result.data.movements[0]).not.toHaveProperty(
          'specialHandlingRequirements'
        )
      })
    })

    describe('Scenario: A Delivery is returned with the receipt once it has been received', () => {
      test('shows when it was received, what was received and how it was treated', async ({
        storeTwoMovementDelivery,
        server,
        getDetails
      }) => {
        await storeTwoMovementDelivery()
        await storeReceipt(server, deliveryId)

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data.receipt).toEqual({
          receiptDateTime: receiptPayload.receiptDateTime,
          physicalDetails,
          treatments: [treatment]
        })
      })

      test('shows no receipt before it is received, or once it is cancelled', async ({
        storeTwoMovementDelivery,
        server,
        getDetails
      }) => {
        await storeTwoMovementDelivery()

        const before = await getDetails()
        await storeReceipt(server, deliveryId)
        await storeReceiptCancellation(server, deliveryId)
        const after = await getDetails()

        expect(before.result.data).not.toHaveProperty('receipt')
        expect(after.result.data).not.toHaveProperty('receipt')
      })
    })

    describe('Scenario: A hazardous Delivery is returned with a single Movement and its consignment note code', () => {
      const hazardousPayload = {
        ...movementPayload,
        wasteItems: [hazardousWasteItem]
      }

      test('shows the waste from a single Movement with its consignment note code', async ({
        server,
        getDetails
      }) => {
        await storeMovements(server, [firstMovementId], {
          payload: { ...hazardousPayload, consignmentNote }
        })
        await storeDelivery(server, firstMovementId, [firstMovementId], {
          wasteType: 'HAZARDOUS'
        })

        const { statusCode, result } = await getDetails(firstMovementId)

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data).toEqual({
          deliveryId: firstMovementId,
          wasteType: 'HAZARDOUS',
          deliveryDateTime,
          movements: [
            { ...plannedMovement([hazardousWasteItem]), consignmentNote }
          ]
        })
      })

      test('shows the reason for no consignment note code', async ({
        server,
        getDetails
      }) => {
        const noCode = { reasonForNoCode: 'Carrier did not provide one' }
        await storeMovements(server, [firstMovementId], {
          payload: { ...hazardousPayload, consignmentNote: noCode }
        })
        await storeDelivery(server, firstMovementId, [firstMovementId], {
          wasteType: 'HAZARDOUS'
        })

        const { result } = await getDetails(firstMovementId)

        expect(result.data.movements).toEqual([
          { ...plannedMovement([hazardousWasteItem]), consignmentNote: noCode }
        ])
      })

      test('shows no consignment note for a non-hazardous Delivery', async ({
        storeTwoMovementDelivery,
        getDetails
      }) => {
        await storeTwoMovementDelivery({
          payload: { ...movementPayload, consignmentNote }
        })

        const { result } = await getDetails()

        expect(result.data.movements[0]).not.toHaveProperty('consignmentNote')
      })

      test('shows a cancelled Movement as it was when cancelled', async ({
        server,
        getDetails
      }) => {
        await storeCancelledMovement(server, firstMovementId, {
          payload: { ...hazardousPayload, consignmentNote }
        })
        await storeDelivery(server, firstMovementId, [firstMovementId], {
          wasteType: 'HAZARDOUS'
        })

        const { statusCode, result } = await getDetails(firstMovementId)

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data.movements[0].wasteItems).toEqual([
          hazardousWasteItem
        ])
      })
    })

    describe('Scenario: A Delivery recorded with no Delivery ID at receipt is returned with the waste received', () => {
      const undocumentedReceiptId = '25RCP7Q4'

      test('shows the waste received as a single group', async ({
        server,
        getDetails
      }) => {
        await storeUndocumentedReceipt(server, undocumentedReceiptId)

        const { statusCode, result } = await getDetails(undocumentedReceiptId)

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result).toEqual({
          data: {
            deliveryId: undocumentedReceiptId,
            wasteType: 'NON_HAZARDOUS',
            movements: [
              { wasteItems: [{ ...wasteItem, treatments: [treatment] }] }
            ],
            receipt: { receiptDateTime }
          }
        })
      })

      test('shows hazardous waste received with its consignment note', async ({
        server,
        getDetails
      }) => {
        await storeUndocumentedReceipt(server, undocumentedReceiptId, {
          payload: {
            ...undocumentedReceiptPayload,
            wasteItems: [{ ...hazardousWasteItem, treatments: [treatment] }],
            consignmentNote
          }
        })

        const { result } = await getDetails(undocumentedReceiptId)

        expect(result.data.wasteType).toEqual('HAZARDOUS')
        expect(result.data.movements[0].consignmentNote).toEqual(
          consignmentNote
        )
      })

      test('does not recognise one that was cancelled', async ({
        server,
        getDetails
      }) => {
        await storeUndocumentedReceipt(server, undocumentedReceiptId)
        await storeUndocumentedReceiptCancellation(
          server,
          undocumentedReceiptId
        )

        const { statusCode } = await getDetails(undocumentedReceiptId)

        expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      })
    })

    describe('Scenario: A Delivery is returned without any details that identify a party or a place', () => {
      test('shows no producer, broker or dealer, organisation, carrier, receiver, site or supporting references', async ({
        storeTwoMovementDelivery,
        server,
        getDetails
      }) => {
        await storeTwoMovementDelivery({ orgId: otherOrganisationId })
        await storeCollection(server, firstMovementId)
        await storeReceipt(server, deliveryId, {
          payload: {
            ...receiptPayload,
            supportingReferences: [
              { label: 'PO_NUMBER', reference: 'PO-123456' }
            ]
          }
        })

        const { statusCode, result } = await getDetails()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        const body = JSON.stringify(result)
        for (const field of [
          'producer',
          'brokerOrDealer',
          'orgId',
          otherOrganisationId,
          'carrier',
          'intendedCarriers',
          'receiver',
          'intendedReceivers',
          'collectionSite',
          'deliverySite',
          'supportingReferences',
          'PO-123456',
          firstMovementId,
          secondMovementId
        ]) {
          expect(body).not.toContain(field)
        }
      })
    })

    describe('Scenario Outline: A Delivery isn’t returned when the Delivery ID is invalid or not recognised', () => {
      test.for(['25KMT', '25KMT4Z9XY', '25KMT-Z9'])(
        'Example: %s is not valid',
        async (value, { getDetails }) => {
          const { statusCode, result } = await getDetails(value)

          expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
          expect(result.errors).toEqual([
            expect.objectContaining({ pointer: '/deliveryId' })
          ])
        }
      )

      test('Example: 25ZZZZ99 is not recognised, as for recording its receipt', async ({
        getDetails
      }) => {
        const { statusCode, result } = await getDetails('25ZZZZ99')

        expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
        expect(result).toEqual({
          type: `${expectedTypeBase}not-found`,
          title: 'Not Found',
          detail: 'No delivery exists with delivery ID: 25ZZZZ99',
          instance: `/${apiVersion}/info/delivery-details/25ZZZZ99`,
          requestId: traceId
        })
      })
    })
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    getDetails
  }) => {
    const findDeliveryRecordSpy = vi.spyOn(
      version.deliveries,
      'findDeliveryRecord'
    )

    const { statusCode, result } = await getDetails(deliveryId, {})

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
    expect(findDeliveryRecordSpy).toHaveBeenCalledTimes(0)
  })

  test('returns a 500 when looking up the Delivery fails', async ({
    getDetails
  }) => {
    vi.spyOn(version.deliveries, 'findDeliveryRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await getDetails()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the request that recorded the Delivery is missing', async ({
    storeTwoMovementDelivery,
    server,
    getDetails
  }) => {
    await storeTwoMovementDelivery()
    await server.db
      .collection(collectionName('requests'))
      .deleteMany({ path: '/beta-3/deliveries' })

    const { statusCode } = await getDetails()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when a delivered Movement is missing', async ({
    storeTwoMovementDelivery,
    server,
    getDetails
  }) => {
    await storeTwoMovementDelivery()
    await server.db
      .collection(collectionName('movements'))
      .deleteMany({ movementId: secondMovementId })

    const { statusCode } = await getDetails()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    storeTwoMovementDelivery,
    server,
    getDetails
  }) => {
    await storeTwoMovementDelivery()
    breakNextResponse(server, (body) => ({ ...body, meta: {} }))

    const { statusCode } = await getDetails()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'GET',
      url: `/${apiVersion}/info/delivery-details/${deliveryId}`,
      headers: forwardedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
