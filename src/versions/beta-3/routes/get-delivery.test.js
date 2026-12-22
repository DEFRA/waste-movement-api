import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import { forwardedHeaders } from '#test/data/organisation-headers.js'
import {
  carrier,
  deliveryDateTime,
  deliverySite,
  supportingReference
} from '../schemas/test-helpers.js'
import { storeCancelledDelivery, storeDelivery } from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const deliveryService = version.deliveries

const HTTP_STATUS_GONE = 410
const traceId = 'get-delivery-trace-id-123'
const goodDeliveryId = '25KMT4Z9'
const unissuedDeliveryId = '25KMT4Z1'
const movementIds = ['25HRA0B2', '25HRA0B3']
const hazardousMovementId = '25HRZ9X7'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

// Every detail a Delivery can have
const fullDeliveryPayload = {
  movementIds,
  carrier,
  deliveryDateTime,
  deliverySite,
  supportingReferences: [supportingReference]
}

const test = routeTest.extend({
  // Requests a Delivery. Background: they are authenticated and have a valid
  // API Code.
  getDelivery: async ({ server }, use) => {
    await use((deliveryId = goodDeliveryId, headers = forwardedHeaders) =>
      server.inject({
        method: 'GET',
        url: `/${apiVersion}/deliveries/${deliveryId}`,
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...headers
        }
      })
    )
  },

  // Expects the Delivery not to be returned, as for an ID never issued
  expectNotRecognised: async ({ getDelivery }, use) => {
    await use(async (deliveryId = goodDeliveryId) => {
      const { statusCode, result } = await getDelivery(deliveryId)

      expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      expect(result).toEqual({
        type: `${expectedTypeBase}not-found`,
        title: 'Not Found',
        detail: `Delivery ID not recognised: ${deliveryId}`,
        instance: `/${apiVersion}/deliveries/${deliveryId}`,
        requestId: traceId
      })
    })
  }
})

describe(`get delivery Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['deliveries', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearStored)
  test.afterEach(clearStored)

  describe('Feature: Retrieving a Delivery', () => {
    describe('Scenario: Delivery details are successfully returned', () => {
      test('returns the Delivery with all the details they submitted', async ({
        server,
        getDelivery
      }) => {
        const stored = await storeDelivery(
          server,
          goodDeliveryId,
          movementIds,
          { payload: fullDeliveryPayload }
        )

        const { statusCode, result, headers } = await getDelivery()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(headers['x-request-id']).toEqual(traceId)
        expect(result).toEqual({
          data: {
            ...fullDeliveryPayload,
            deliveryId: goodDeliveryId,
            wasteType: 'NON_HAZARDOUS'
          },
          meta: {
            revision: 1,
            createdAt: stored.createdAt.toISOString(),
            updatedAt: stored.createdAt.toISOString()
          }
        })
      })

      test('returns the Movements delivered once, when one was submitted twice', async ({
        server,
        getDelivery
      }) => {
        await storeDelivery(server, goodDeliveryId, movementIds, {
          payload: {
            ...fullDeliveryPayload,
            movementIds: [...movementIds, movementIds[0]]
          }
        })

        const { statusCode, result } = await getDelivery()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data.movementIds).toEqual(movementIds)
      })

      test("returns a hazardous Delivery, under its Movement's ID", async ({
        server,
        getDelivery
      }) => {
        const { movementIds: _omitted, ...hazPayload } = fullDeliveryPayload
        await storeDelivery(
          server,
          hazardousMovementId,
          [hazardousMovementId],
          {
            payload: hazPayload,
            wasteType: 'HAZARDOUS'
          }
        )

        const { statusCode, result } = await getDelivery(hazardousMovementId)

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data).toEqual({
          ...hazPayload,
          deliveryId: hazardousMovementId,
          movementIds: [hazardousMovementId],
          wasteType: 'HAZARDOUS'
        })
      })
    })

    describe("Scenario: A cancelled Delivery isn't returned", () => {
      test('returns a 410, saying the Delivery has been cancelled', async ({
        server,
        getDelivery
      }) => {
        await storeCancelledDelivery(server, goodDeliveryId, movementIds)

        const { statusCode, result } = await getDelivery()

        expect(statusCode).toEqual(HTTP_STATUS_GONE)
        expect(result).toEqual({
          type: `${expectedTypeBase}gone`,
          title: 'Gone',
          detail: `Delivery ${goodDeliveryId} has been cancelled`,
          instance: `/${apiVersion}/deliveries/${goodDeliveryId}`,
          requestId: traceId
        })
      })
    })

    describe("Scenario: A Delivery isn't returned when they aren't permitted to see it", () => {
      test("returns another organisation's Delivery as not recognised, in the same way as an ID never issued", async ({
        server,
        getDelivery,
        expectNotRecognised
      }) => {
        await storeDelivery(server, goodDeliveryId, movementIds, {
          orgId: otherOrganisationId
        })

        await expectNotRecognised()

        const unissued = await getDelivery(unissuedDeliveryId)
        const othersOrg = await getDelivery()
        expect(othersOrg.result).toEqual({
          ...unissued.result,
          detail: unissued.result.detail.replace(
            unissuedDeliveryId,
            goodDeliveryId
          ),
          instance: unissued.result.instance.replace(
            unissuedDeliveryId,
            goodDeliveryId
          )
        })
      })
    })

    describe("Scenario: A Delivery isn't returned when it is not recognised", () => {
      test('returns a 404, saying the Delivery ID is not recognised', async ({
        expectNotRecognised
      }) => {
        await expectNotRecognised(unissuedDeliveryId)
      })
    })
  })

  test('returns a 400 when the deliveryId is not in the ID format', async ({
    getDelivery
  }) => {
    const { statusCode, result } = await getDelivery('NONEXISTENT')

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      expect.objectContaining({ pointer: '/deliveryId' })
    ])
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    getDelivery
  }) => {
    const findOwnDeliveryRecordSpy = vi.spyOn(
      deliveryService,
      'findOwnDeliveryRecord'
    )

    const { statusCode, result } = await getDelivery(goodDeliveryId, {})

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
    expect(findOwnDeliveryRecordSpy).toHaveBeenCalledTimes(0)
  })

  test('returns a 500 when looking up the Delivery fails', async ({
    getDelivery
  }) => {
    vi.spyOn(deliveryService, 'findOwnDeliveryRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await getDelivery()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the request that recorded it is missing', async ({
    server,
    getDelivery
  }) => {
    await storeDelivery(server, goodDeliveryId, movementIds)
    await server.db.collection(collectionName('requests')).deleteMany({})

    const { statusCode } = await getDelivery()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server,
    getDelivery
  }) => {
    await storeDelivery(server, goodDeliveryId, movementIds, {
      payload: fullDeliveryPayload
    })
    breakNextResponse(server, (body) => ({ ...body, meta: undefined }))

    const { statusCode } = await getDelivery()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'GET',
      url: `/${apiVersion}/deliveries/${goodDeliveryId}`,
      headers: forwardedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
