import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { forwardedHeaders } from '#test/data/organisation-headers.js'
import { fromPayload } from '#/common/data/payload.js'
import {
  receiptPayload,
  storeCancelledDelivery,
  storeDelivery,
  storeReceipt
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const HTTP_STATUS_GONE = 410
const traceId = 'cancel-delivery-trace-id'
const goodDeliveryId = '25KMT4Z9'
const hazardousId = '25HRZ9X7'
const movementIds = ['25HRA0B2', '25HRA0B3']
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
const xReason = '%"Delivered to the wrong site."'
const path = `/${apiVersion}/deliveries/{deliveryId}`

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const test = routeTest.extend({
  // Cancels a Delivery. Background: they are authenticated and have a valid
  // API Code. The reason goes in `x-reason`, left out when it's null.
  cancelDelivery: async ({ server }, use) => {
    await use(({ deliveryId = goodDeliveryId, reason = xReason } = {}) =>
      server.inject({
        method: 'DELETE',
        url: `/${apiVersion}/deliveries/${deliveryId}`,
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...forwardedHeaders,
          ...(reason === null ? {} : { 'x-reason': reason })
        }
      })
    )
  },

  getDelivery: async ({ server }, use) => {
    await use((deliveryId = goodDeliveryId) =>
      server.inject({
        method: 'GET',
        url: `/${apiVersion}/deliveries/${deliveryId}`,
        headers: {
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...forwardedHeaders
        }
      })
    )
  }
})

describe(`DELETE /${apiVersion}/deliveries/{deliveryId}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['deliveries', 'receipts', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearStored)
  test.afterEach(clearStored)

  test('cancels a non-hazardous Delivery, keeping it marked cancelled, with its history', async ({
    server,
    cancelDelivery,
    getDelivery
  }) => {
    const stored = await storeDelivery(server, goodDeliveryId, movementIds)

    const { statusCode, payload, headers } = await cancelDelivery()

    expect(statusCode).toEqual(HTTP_STATUS.NO_CONTENT)
    expect(payload).toEqual('')
    expect(headers['x-request-id']).toEqual(traceId)

    const cancelled = await version.deliveries.findDeliveryRecord(
      server.db,
      goodDeliveryId
    )
    expect(cancelled).toMatchObject({
      _id: stored._id,
      revision: 1,
      isCancelled: true
    })
    const [, entry] = await version.history.findEntityHistory(
      server.db,
      'delivery',
      stored._id
    )
    expect(entry).toMatchObject({
      action: 'cancelled',
      requestId: traceId,
      reason: 'Delivered to the wrong site.'
    })
    const request = await version.requests.findRequestRecord(server.db, traceId)
    expect(request).toMatchObject({
      method: 'DELETE',
      path,
      params: { deliveryId: goodDeliveryId }
    })
    expect(fromPayload(request.payload)).toBeNull()

    expect((await getDelivery()).statusCode).toEqual(HTTP_STATUS_GONE)
  })

  test('returns a 410 when it has already been cancelled', async ({
    server,
    cancelDelivery
  }) => {
    await storeCancelledDelivery(server, goodDeliveryId, movementIds)

    const { statusCode, result } = await cancelDelivery()

    expect(statusCode).toEqual(HTTP_STATUS_GONE)
    expect(result).toEqual({
      type: `${expectedTypeBase}gone`,
      title: 'Gone',
      detail: `Delivery ${goodDeliveryId} has already been cancelled`,
      instance: `/${apiVersion}/deliveries/${goodDeliveryId}`,
      requestId: traceId
    })
  })

  test('returns a 409 for a hazardous Delivery, leaving it as it was', async ({
    server,
    cancelDelivery
  }) => {
    const stored = await storeDelivery(server, hazardousId, [hazardousId], {
      wasteType: 'HAZARDOUS'
    })

    const { statusCode, result } = await cancelDelivery({
      deliveryId: hazardousId
    })

    expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
    expect(result.detail).toEqual(
      `Delivery ${hazardousId} is hazardous and cannot be cancelled`
    )
    expect(
      await version.deliveries.findDeliveryRecord(server.db, hazardousId)
    ).toEqual(stored)
  })

  test.for([
    ["another organisation's Delivery", otherOrganisationId],
    ['a Delivery ID never issued', null]
  ])('returns a 404 for %s', async ([, orgId], { server, cancelDelivery }) => {
    if (orgId) {
      await storeDelivery(server, goodDeliveryId, movementIds, { orgId })
    }

    const { statusCode, result } = await cancelDelivery()

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual(
      `Delivery ID not recognised: ${goodDeliveryId}`
    )
  })

  test('returns a 400 when x-reason is not provided, cancelling nothing', async ({
    server,
    cancelDelivery
  }) => {
    const stored = await storeDelivery(server, goodDeliveryId, movementIds)

    const { statusCode, result } = await cancelDelivery({ reason: null })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      {
        errorType: 'NotProvided',
        message: "'x-reason' is required",
        pointer: '/x-reason'
      }
    ])
    expect(
      await version.deliveries.findDeliveryRecord(server.db, goodDeliveryId)
    ).toEqual(stored)
  })

  test('leaves its Receipt as it was', async ({ server, cancelDelivery }) => {
    await storeDelivery(server, goodDeliveryId, movementIds)
    await storeReceipt(server, goodDeliveryId)
    const before = await version.receipts.findReceiptRecord(
      server.db,
      goodDeliveryId
    )

    expect((await cancelDelivery()).statusCode).toEqual(HTTP_STATUS.NO_CONTENT)

    expect(
      await version.receipts.findReceiptRecord(server.db, goodDeliveryId)
    ).toEqual(before)
  })

  test('a Receipt can still be recorded against a cancelled Delivery', async ({
    server
  }) => {
    await storeCancelledDelivery(server, goodDeliveryId, movementIds)

    const { statusCode } = await server.inject({
      method: 'POST',
      url: `/${apiVersion}/deliveries/${goodDeliveryId}/receipt`,
      payload: receiptPayload,
      headers: {
        Authorization: `Basic ${requestBasicAuthTest1}`,
        ...forwardedHeaders
      }
    })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
  })

  test('logs a rejected cancellation against the Movements delivered', async ({
    server
  }) => {
    await storeDelivery(server, goodDeliveryId, movementIds)
    const { settings } = server.match('DELETE', path)

    expect(
      await settings.app.findDeliveryMovementIds(server.db, goodDeliveryId)
    ).toEqual(movementIds)
    expect(settings.app.journeyStep).toEqual('delivery-cancelled')
  })

  test('returns 401 when unauthenticated', async ({ server }) => {
    const { statusCode } = await server.inject({
      method: 'DELETE',
      url: `/${apiVersion}/deliveries/${goodDeliveryId}`,
      headers: { ...forwardedHeaders, 'x-reason': xReason }
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
