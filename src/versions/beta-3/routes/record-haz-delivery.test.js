import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import {
  forwardedHeaders,
  forwardedOrganisationId
} from '#test/data/organisation-headers.js'
import {
  carrier,
  deliveryDateTime,
  deliverySite,
  hazardousWasteItem,
  supportingReference
} from '../schemas/test-helpers.js'
import {
  createdMeta,
  storeCancelledMovement,
  storeMovements
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const hazardousId = '25HRZ9X7'
const nonHazardousId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
const deliveryDetails = { carrier, deliveryDateTime, deliverySite }

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const urlFor = (movementId) =>
  `/${apiVersion}/movements/${movementId}/haz-delivery`

const test = routeTest.extend({
  // Records the hazardous Delivery of a Movement. Background: they are
  // authenticated and have a valid API Code.
  deliver: async ({ server }, use) => {
    await use(
      ({
        movementId = hazardousId,
        payload = deliveryDetails,
        traceId = 'haz-delivery-trace-id',
        orgId
      } = {}) =>
        server.inject({
          method: 'POST',
          url: urlFor(movementId),
          payload,
          headers: {
            'x-cdp-request-id': traceId,
            Authorization: `Basic ${requestBasicAuthTest1}`,
            ...forwardedHeaders,
            ...(orgId ? { 'x-dwt-organisation-id': orgId } : {})
          }
        })
    )
  },

  // The stored Deliveries, without their generated fields
  findDeliveries: async ({ server }, use) => {
    await use(() =>
      server.db
        .collection(collectionName('deliveries'))
        .find(
          {},
          {
            projection: {
              _id: 0,
              orgId: 1,
              requestId: 1,
              deliveryId: 1,
              movementIds: 1,
              wasteType: 1,
              isCancelled: 1
            }
          }
        )
        .toArray()
    )
  },

  // Given a hazardous Movement, created by `orgId`
  storeHazardous: async ({ server }, use) => {
    await use((orgId = forwardedOrganisationId) =>
      storeMovements(server, [hazardousId], {
        wasteItems: [hazardousWasteItem],
        orgId
      })
    )
  }
})

describe(`POST /${apiVersion}/movements/{movementId}/haz-delivery`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['movements', 'deliveries', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearStored)
  test.afterEach(clearStored)

  test("records the Delivery under the Movement's ID", async ({
    storeHazardous,
    deliver,
    findDeliveries
  }) => {
    await storeHazardous()

    const { statusCode, result, headers } = await deliver()

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(headers['x-request-id']).toEqual('haz-delivery-trace-id')
    expect(result).toEqual({
      data: { deliveryId: hazardousId },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expect(await findDeliveries()).toEqual([
      {
        orgId: forwardedOrganisationId,
        requestId: 'haz-delivery-trace-id',
        deliveryId: hazardousId,
        movementIds: [hazardousId],
        wasteType: 'HAZARDOUS',
        isCancelled: false
      }
    ])
  })

  test('succeeds again without storing anything, when the same request is sent again', async ({
    storeHazardous,
    deliver,
    findDeliveries
  }) => {
    await storeHazardous()
    await deliver()

    const { statusCode, result } = await deliver({ traceId: 'retry' })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result.data).toEqual({ deliveryId: hazardousId })
    expect(await findDeliveries()).toHaveLength(1)
  })

  test.for([
    [
      'a different Delivery',
      {
        payload: {
          ...deliveryDetails,
          supportingReferences: [supportingReference]
        }
      }
    ],
    [
      'the same request from another organisation',
      { orgId: otherOrganisationId }
    ]
  ])(
    'returns a 409 for %s',
    async ([, second], { storeHazardous, deliver }) => {
      await storeHazardous()
      await deliver()

      const { statusCode, result } = await deliver({
        traceId: 'second',
        ...second
      })

      expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
      expect(result.detail).toEqual(
        `A delivery has already been recorded for movement ID: ${hazardousId}`
      )
    }
  )

  test("delivers another organisation's Movement", async ({
    storeHazardous,
    deliver
  }) => {
    await storeHazardous(otherOrganisationId)

    const { statusCode } = await deliver()

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
  })

  test('returns a 400 for a non-hazardous Movement, storing nothing', async ({
    server,
    deliver,
    findDeliveries
  }) => {
    await storeMovements(server, [nonHazardousId])

    const { statusCode, result } = await deliver({ movementId: nonHazardousId })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      type: `${expectedTypeBase}bad-request`,
      title: 'Bad Request',
      detail: `Movement ${nonHazardousId} is not hazardous; record it with POST /deliveries`,
      instance: urlFor(nonHazardousId),
      requestId: 'haz-delivery-trace-id'
    })
    expect(await findDeliveries()).toEqual([])
  })

  test('returns a 404 for an unknown Movement', async ({ deliver }) => {
    const { statusCode, result } = await deliver()

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual(`Movement ID not recognised: ${hazardousId}`)
  })

  test('delivers a cancelled hazardous Movement', async ({
    server,
    deliver,
    findDeliveries
  }) => {
    await storeCancelledMovement(server, hazardousId, {
      wasteItems: [hazardousWasteItem]
    })

    const { statusCode, result } = await deliver()

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result.data).toEqual({ deliveryId: hazardousId })
    expect(await findDeliveries()).toEqual([
      {
        orgId: forwardedOrganisationId,
        requestId: 'haz-delivery-trace-id',
        deliveryId: hazardousId,
        movementIds: [hazardousId],
        wasteType: 'HAZARDOUS',
        isCancelled: false
      }
    ])
  })

  test('returns a 400 for a cancelled non-hazardous Movement', async ({
    server,
    deliver,
    findDeliveries
  }) => {
    await storeCancelledMovement(server, hazardousId)

    const { statusCode, result } = await deliver()

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual(
      `Movement ${hazardousId} is not hazardous; record it with POST /deliveries`
    )
    expect(await findDeliveries()).toEqual([])
  })

  test('returns a 400 when movementIds is sent in the body', async ({
    storeHazardous,
    deliver
  }) => {
    await storeHazardous()

    const { statusCode } = await deliver({
      payload: { ...deliveryDetails, movementIds: [hazardousId] }
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
  })

  test('returns 401 when unauthenticated', async ({ server }) => {
    const { statusCode } = await server.inject({
      method: 'POST',
      url: urlFor(hazardousId),
      payload: deliveryDetails,
      headers: forwardedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
