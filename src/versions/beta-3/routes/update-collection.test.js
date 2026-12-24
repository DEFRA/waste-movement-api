import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import {
  clientHeaders,
  forwardedHeaders,
  organisationHeaders
} from '#test/data/organisation-headers.js'
import { fromPayload, hashPayload } from '#/common/data/payload.js'
import { ConcurrentChangeError } from '#/common/data/entity-store.js'
import {
  address,
  brokerOrDealerEntry,
  carrier,
  collectionSite
} from '../schemas/test-helpers.js'
import {
  collectionPayload,
  metaOf,
  readCollection,
  storeCollection,
  storeCollectionCancellation,
  storeMovements
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const collectionService = version.collections

const traceId = 'update-collection-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
// As sent, an RFC 9651 Display String, and as stored, decoded
const xReason = '%"Carrier details corrected, d%c5%b5r gwastraff"'
const reason = 'Carrier details corrected, dŵr gwastraff'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const correctedPayload = {
  ...collectionPayload,
  collectionDateTime: '2026-01-15T10:15:00Z'
}

// A valid update to each part the scenario outline names
const changes = [
  [
    'carrier',
    {
      ...collectionPayload,
      carrier: { ...carrier, vehicleRegistration: 'XY34 ZZZ' }
    }
  ],
  [
    'collection site',
    {
      ...collectionPayload,
      collectionSite: {
        ...collectionSite,
        address: { ...address, fullAddress: '12 Industrial Way, Test City' }
      }
    }
  ],
  [
    'specialHandlingRequirements',
    { ...collectionPayload, specialHandlingRequirements: 'Keep upright' }
  ],
  [
    'brokerOrDealer',
    {
      ...collectionPayload,
      brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] }
    }
  ]
]

const reasonError = (message, errorType) => [
  { errorType, message, pointer: '/x-reason' }
]

const test = routeTest.extend({
  // Updates a Movement's Collection. Background: they are authenticated and
  // have a valid API Code. The reason goes in `x-reason`, left out when it's
  // null.
  updateCollection: async ({ server }, use) => {
    await use(
      (
        payload,
        {
          movementId = goodMovementId,
          reason: sentReason = xReason,
          headers = forwardedHeaders
        } = {}
      ) =>
        server.inject({
          method: 'PUT',
          url: `/${apiVersion}/movements/${movementId}/collection`,
          payload,
          headers: {
            'x-cdp-request-id': traceId,
            Authorization: `Basic ${requestBasicAuthTest1}`,
            ...headers,
            ...(sentReason === null ? {} : { 'x-reason': sentReason })
          }
        })
    )
  },

  // Given they have a Collection
  storedCollection: async ({ server }, use) => {
    await storeMovements(server, [goodMovementId])
    await storeCollection(server, goodMovementId)
    await use(await readCollection(server, goodMovementId))
  },

  // Expects the Collection to be updated to its next revision with the payload
  expectUpdated: async ({ server, updateCollection }, use) => {
    await use(async (payload, options) => {
      const { statusCode, result, headers } = await updateCollection(
        payload,
        options
      )

      expect(statusCode).toEqual(HTTP_STATUS.OK)
      expect(headers['x-request-id']).toEqual(traceId)
      const stored = await readCollection(server, goodMovementId)
      expect(result).toEqual({
        data: { movementId: goodMovementId },
        meta: metaOf(stored.collection),
        validation: { warnings: [] }
      })
      expect(stored.collection.revision).toBe(1)
      expect(stored.body).toEqual(payload)
      return stored
    })
  },

  // Expects the Collection not to be updated, with these errors
  expectNotUpdated: async ({ server, updateCollection }, use) => {
    await use(async (payload, errors, options) => {
      const before = await readCollection(server, goodMovementId)

      const { statusCode, result } = await updateCollection(payload, options)

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(errors)
      expect(await readCollection(server, goodMovementId)).toEqual(before)
    })
  },

  // Expects the Collection not to be updated, as one not recognised
  expectNotRecognised: async ({ updateCollection }, use) => {
    await use(async (detail, movementId = goodMovementId) => {
      const updateSpy = vi.spyOn(collectionService, 'updateCollectionRecord')

      const { statusCode, result } = await updateCollection(correctedPayload, {
        movementId
      })

      expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      expect(result).toEqual({
        type: `${expectedTypeBase}not-found`,
        title: 'Not Found',
        detail,
        instance: `/${apiVersion}/movements/${movementId}/collection`,
        requestId: traceId
      })
      expect(updateSpy).toHaveBeenCalledTimes(0)
    })
  }
})

describe(`update collection Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['movements', 'collections', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearStored)
  test.afterEach(clearStored)

  describe('Feature: Reporting an update to a Collection', () => {
    describe('Scenario: A Collection is updated', () => {
      test('updates the Collection with valid details, recording who updated it and why', async ({
        server,
        storedCollection,
        expectUpdated
      }) => {
        const { collection, history } = await expectUpdated(correctedPayload, {
          headers: {
            ...organisationHeaders,
            ...clientHeaders,
            'x-dwt-client-id': 'updating-client',
            'x-dwt-client-name': encodeURIComponent('Updating Systems Ltd')
          }
        })

        expect(collection).toEqual({
          ...storedCollection.collection,
          revision: 1,
          updatedAt: expect.any(Date)
        })
        expect(history).toEqual([
          storedCollection.history[0],
          expect.objectContaining({
            revision: 1,
            action: 'updated',
            requestId: traceId,
            reason,
            createdAt: collection.updatedAt
          })
        ])
        expect(
          await version.requests.findRequestRecord(server.db, traceId)
        ).toMatchObject({
          orgId: storedCollection.collection.orgId,
          clientId: 'updating-client',
          clientName: 'Updating Systems Ltd',
          method: 'PUT',
          path: `/${apiVersion}/movements/{movementId}/collection`,
          params: { movementId: goodMovementId },
          payloadHash: hashPayload(correctedPayload)
        })
      })
    })

    describe("Scenario: A Collection isn't updated when a detail is invalid", () => {
      test('rejects the update, reporting each invalid field', async ({
        storedCollection,
        expectNotUpdated
      }) => {
        const { carrier: _, ...withoutCarrier } = correctedPayload

        await expectNotUpdated(
          { ...withoutCarrier, collectionDateTime: 'not-a-date' },
          [
            expect.objectContaining({
              errorType: 'NotProvided',
              pointer: '/carrier'
            }),
            expect.objectContaining({ pointer: '/collectionDateTime' })
          ]
        )
      })

      test('rejects an invalid detail before looking up the Collection', async ({
        updateCollection
      }) => {
        const findCollectionRecordSpy = vi.spyOn(
          collectionService,
          'findCollectionRecord'
        )

        const { statusCode } = await updateCollection({
          ...correctedPayload,
          apiCode: 'not allowed'
        })

        expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
        expect(findCollectionRecordSpy).toHaveBeenCalledTimes(0)
      })
    })

    describe("Scenario: A Collection isn't updated when it is not recognised", () => {
      test('rejects an update when no Collection has been recorded for the Movement', async ({
        server,
        expectNotRecognised
      }) => {
        await storeMovements(server, [goodMovementId])

        await expectNotRecognised(
          `No Collection has been recorded for Movement ${goodMovementId}`
        )
      })

      test('rejects an update for a Movement ID that has not been issued', async ({
        expectNotRecognised
      }) => {
        await expectNotRecognised(
          'Movement ID not recognised: 25HRA0B9',
          '25HRA0B9'
        )
      })

      test("rejects an update to another organisation's Collection, as for an ID never issued", async ({
        server,
        expectNotRecognised
      }) => {
        await storeMovements(server, [goodMovementId])
        await storeCollection(server, goodMovementId, {
          orgId: otherOrganisationId
        })

        await expectNotRecognised(
          `Movement ID not recognised: ${goodMovementId}`
        )

        expect(
          (await readCollection(server, goodMovementId)).collection.revision
        ).toBe(0)
      })
    })

    describe('Scenario Outline: A Collection is updated when x-reason is applied correctly', () => {
      test.for(changes)(
        'updates the Collection with valid %s when x-reason is provided',
        async ([, payload], { storedCollection, expectUpdated }) => {
          const { history } = await expectUpdated(payload)

          expect(history.at(-1).reason).toEqual(reason)
        }
      )
    })

    describe("Scenario Outline: A Collection isn't updated when x-reason is applied incorrectly", () => {
      test.for(changes)(
        'rejects valid %s when x-reason is not provided, saying it is required',
        async ([, payload], { storedCollection, expectNotUpdated }) => {
          await expectNotUpdated(
            payload,
            reasonError("'x-reason' is required", 'NotProvided'),
            { reason: null }
          )
        }
      )

      test.for([
        ['not a Display String', 'Carrier details corrected', 'InvalidFormat'],
        ['blank', '%"   "', 'InvalidValue'],
        ['too long', `%"${'a'.repeat(281)}"`, 'OutOfRange']
      ])(
        'rejects an x-reason that is %s',
        async (
          [, sentReason, errorType],
          { storedCollection, expectNotUpdated }
        ) => {
          await expectNotUpdated(
            changes[0][1],
            [expect.objectContaining({ errorType, pointer: '/x-reason' })],
            { reason: sentReason }
          )
        }
      )
    })

    describe("Scenario: A cancelled Collection isn't updated", () => {
      test('returns a 404, saying no Collection has been recorded, storing nothing', async ({
        server,
        updateCollection
      }) => {
        await storeMovements(server, [goodMovementId])
        await storeCollection(server, goodMovementId)
        await storeCollectionCancellation(server, goodMovementId)

        const { statusCode, result } = await updateCollection(correctedPayload)

        expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
        expect(result).toEqual({
          type: `${expectedTypeBase}not-found`,
          title: 'Not Found',
          detail: `No Collection has been recorded for Movement ${goodMovementId}`,
          instance: `/${apiVersion}/movements/${goodMovementId}/collection`,
          requestId: traceId
        })
        expect(
          await collectionService.findCollectionRecord(
            server.db,
            goodMovementId
          )
        ).toBeNull()
        expect(
          await version.requests.findRequestRecord(server.db, traceId)
        ).toBeNull()
      })
    })
  })

  test('changes nothing, keeping its revision, when the same data is sent again', async ({
    server,
    storedCollection,
    updateCollection
  }) => {
    // The same request with its keys in another order, as a retry might be
    const reordered = Object.fromEntries(
      Object.entries(collectionPayload).reverse()
    )

    const { statusCode, result } = await updateCollection(reordered)

    expect(statusCode).toEqual(HTTP_STATUS.OK)
    expect(result).toEqual({
      data: { movementId: goodMovementId },
      meta: metaOf(storedCollection.collection),
      validation: { warnings: [] }
    })
    expect(await readCollection(server, goodMovementId)).toEqual(
      storedCollection
    )
    expect(
      await version.requests.findRequestRecord(server.db, traceId)
    ).toBeNull()
  })

  test('returns a 409, storing nothing, when another request changed the Collection at the same time', async ({
    server,
    storedCollection,
    updateCollection
  }) => {
    vi.spyOn(collectionService, 'updateCollectionRecord').mockRejectedValue(
      new ConcurrentChangeError()
    )

    const { statusCode, result } = await updateCollection(correctedPayload)

    expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
    expect(result).toMatchObject({
      title: 'Conflict',
      detail: expect.stringContaining('changed by another request')
    })
    expect(
      await version.requests.findRequestRecord(server.db, traceId)
    ).toBeNull()
  })

  test('returns a 500 when storing the update fails', async ({
    storedCollection,
    updateCollection
  }) => {
    vi.spyOn(collectionService, 'updateCollectionRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await updateCollection(correctedPayload)

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('is a 500, changing nothing, when no software provider was forwarded', async ({
    server,
    storedCollection,
    updateCollection
  }) => {
    const { statusCode } = await updateCollection(correctedPayload, {
      headers: organisationHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    expect(await readCollection(server, goodMovementId)).toEqual(
      storedCollection
    )
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    storedCollection,
    updateCollection
  }) => {
    const { statusCode, result } = await updateCollection(correctedPayload, {
      headers: {}
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server,
    storedCollection,
    updateCollection
  }) => {
    breakNextResponse(server, (body) => ({ ...body, data: 'not-null' }))

    const { statusCode } = await updateCollection(correctedPayload)

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'PUT',
      url: `/${apiVersion}/movements/${goodMovementId}/collection`,
      payload: correctedPayload,
      headers: { ...forwardedHeaders, 'x-reason': xReason }
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })

  test('stores the body as sent', async ({
    server,
    storedCollection,
    expectUpdated
  }) => {
    await expectUpdated(correctedPayload)

    const { payload } = await version.requests.findRequestRecord(
      server.db,
      traceId
    )
    expect(fromPayload(payload)).toEqual(correctedPayload)
  })
})
