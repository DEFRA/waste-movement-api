import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import {
  forwardedClient,
  forwardedHeaders
} from '#test/data/organisation-headers.js'
import { fromPayload } from '#/common/data/payload.js'
import { ConcurrentChangeError } from '#/common/data/entity-store.js'
import {
  collectionPayload,
  readCollection,
  storeCollection,
  storeCollectionCancellation,
  storeMovements
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const collectionService = version.collections

// Not in HTTP_STATUS
const HTTP_STATUS_GONE = 410
const traceId = 'cancel-collection-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
// As sent, an RFC 9651 Display String, and as stored, decoded
const xReason = '%"Collection recorded by mistake."'
const reason = 'Collection recorded by mistake.'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const test = routeTest.extend({
  // Cancels a Movement's Collection. Background: they are authenticated and
  // have a valid API Code. The reason goes in `x-reason`, left out when it's
  // null.
  cancelCollection: async ({ server }, use) => {
    await use(
      ({
        movementId = goodMovementId,
        reason: sentReason = xReason,
        headers = forwardedHeaders,
        payload
      } = {}) =>
        server.inject({
          method: 'DELETE',
          url: `/${apiVersion}/movements/${movementId}/collection`,
          headers: {
            'x-cdp-request-id': traceId,
            Authorization: `Basic ${requestBasicAuthTest1}`,
            ...headers,
            ...(sentReason === null ? {} : { 'x-reason': sentReason })
          },
          ...(payload === undefined ? {} : { payload })
        })
    )
  },

  // Given they have a Collection
  storedCollection: async ({ server }, use) => {
    await storeMovements(server, [goodMovementId])
    await storeCollection(server, goodMovementId)
    await use(await readCollection(server, goodMovementId))
  },

  // Expects the Collection not to be cancelled, with these errors
  expectNotCancelled: async ({ server, cancelCollection }, use) => {
    await use(async (options, errors) => {
      const cancelSpy = vi.spyOn(collectionService, 'cancelCollectionRecord')
      const before = await readCollection(server, goodMovementId)

      const { statusCode, result } = await cancelCollection(options)

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(errors)
      expect(cancelSpy).toHaveBeenCalledTimes(0)
      expect(await readCollection(server, goodMovementId)).toEqual(before)
    })
  }
})

describe(`cancel collection Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['movements', 'collections', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearStored)
  test.afterEach(clearStored)

  describe('Feature: Cancelling a Collection', () => {
    describe('Scenario: A Collection is cancelled', () => {
      test('cancels the Collection when a valid x-reason is provided, removing it and keeping its history', async ({
        server,
        storedCollection,
        cancelCollection
      }) => {
        const { statusCode, payload, headers } = await cancelCollection()

        expect(statusCode).toEqual(HTTP_STATUS.NO_CONTENT)
        expect(payload).toEqual('')
        expect(headers['x-request-id']).toEqual(traceId)

        const { collection } = storedCollection
        expect(
          await collectionService.findCollectionRecord(
            server.db,
            goodMovementId
          )
        ).toBeNull()
        expect(
          await version.history.findEntityHistory(
            server.db,
            'collection',
            collection._id
          )
        ).toEqual([
          storedCollection.history[0],
          expect.objectContaining({
            revision: 1,
            action: 'cancelled',
            requestId: traceId,
            reason
          })
        ])

        const request = await version.requests.findRequestRecord(
          server.db,
          traceId
        )
        expect(request).toMatchObject({
          ...forwardedClient,
          orgId: collection.orgId,
          method: 'DELETE',
          path: `/${apiVersion}/movements/{movementId}/collection`,
          params: { movementId: goodMovementId }
        })
        // A DELETE sends no body
        expect(fromPayload(request.payload)).toBeNull()
      })

      test('lets a new Collection be recorded for the Movement', async ({
        server,
        storedCollection,
        cancelCollection
      }) => {
        await cancelCollection()

        const { statusCode } = await server.inject({
          method: 'POST',
          url: `/${apiVersion}/movements/${goodMovementId}/collection`,
          payload: collectionPayload,
          headers: {
            'x-cdp-request-id': 'recorded-again-trace-id',
            Authorization: `Basic ${requestBasicAuthTest1}`,
            ...forwardedHeaders
          }
        })

        expect(statusCode).toEqual(HTTP_STATUS.CREATED)
        const { collection, history } = await readCollection(
          server,
          goodMovementId
        )
        expect(collection._id).not.toEqual(storedCollection.collection._id)
        expect(history).toEqual([
          expect.objectContaining({
            revision: 0,
            action: 'created',
            requestId: 'recorded-again-trace-id'
          })
        ])
      })
    })

    describe("Scenario: A Collection isn't cancelled when x-reason is not provided", () => {
      test('rejects the cancellation, saying the x-reason is required', async ({
        storedCollection,
        expectNotCancelled
      }) => {
        await expectNotCancelled({ reason: null }, [
          {
            errorType: 'NotProvided',
            message: "'x-reason' is required",
            pointer: '/x-reason'
          }
        ])
      })

      test.for([
        ['empty', '', 'InvalidFormat'],
        ['not a Display String', 'Recorded by mistake', 'InvalidFormat'],
        ['blank', '%"   "', 'InvalidValue'],
        ['too long', `%"${'a'.repeat(281)}"`, 'OutOfRange']
      ])(
        'rejects the cancellation, saying the x-reason is invalid when it is %s',
        async (
          [, sentReason, errorType],
          { storedCollection, expectNotCancelled }
        ) => {
          await expectNotCancelled({ reason: sentReason }, [
            expect.objectContaining({ errorType, pointer: '/x-reason' })
          ])
        }
      )
    })

    describe("Scenario: A Collection isn't cancelled when the request has a body", () => {
      test.for([
        ['a JSON object', { reason: 'Recorded by mistake' }],
        ['an empty JSON object', {}]
      ])(
        'returns a 400 Bad Request, cancelling nothing, for %s',
        async ([, payload], { server, storedCollection, cancelCollection }) => {
          const cancelSpy = vi.spyOn(
            collectionService,
            'cancelCollectionRecord'
          )

          const { statusCode, result } = await cancelCollection({ payload })

          expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
          expect(result).toEqual({
            type: `${expectedTypeBase}bad-request`,
            title: 'Bad Request',
            detail: 'The request must not have a body',
            instance: `/${apiVersion}/movements/${goodMovementId}/collection`,
            requestId: traceId
          })
          expect(cancelSpy).toHaveBeenCalledTimes(0)
          expect(await readCollection(server, goodMovementId)).toEqual(
            storedCollection
          )
        }
      )
    })

    describe("Scenario: A Collection isn't cancelled twice", () => {
      test('returns a 410, saying the Collection has already been cancelled, storing nothing', async ({
        server,
        cancelCollection
      }) => {
        await storeMovements(server, [goodMovementId])
        await storeCollection(server, goodMovementId)
        await storeCollectionCancellation(server, goodMovementId)
        const cancelSpy = vi.spyOn(collectionService, 'cancelCollectionRecord')

        const { statusCode, result } = await cancelCollection()

        expect(statusCode).toEqual(HTTP_STATUS_GONE)
        expect(result).toEqual({
          type: `${expectedTypeBase}gone`,
          title: 'Gone',
          detail: `The Collection for Movement ${goodMovementId} has already been cancelled`,
          instance: `/${apiVersion}/movements/${goodMovementId}/collection`,
          requestId: traceId
        })
        expect(cancelSpy).toHaveBeenCalledTimes(0)
        expect(
          await version.requests.findRequestRecord(server.db, traceId)
        ).toBeNull()
      })
    })
  })

  test('returns a 404 for a Movement ID that has not been issued', async ({
    cancelCollection
  }) => {
    const { statusCode, result } = await cancelCollection({
      movementId: '25HRA0B9'
    })

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual('Movement ID not recognised: 25HRA0B9')
  })

  test('returns a 404 when no Collection has been recorded for their Movement', async ({
    server,
    cancelCollection
  }) => {
    await storeMovements(server, [goodMovementId])

    const { statusCode, result } = await cancelCollection()

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual(
      `No Collection has been recorded for Movement ${goodMovementId}`
    )
  })

  test("returns a 404, cancelling nothing, for another organisation's Collection", async ({
    server,
    cancelCollection
  }) => {
    await storeMovements(server, [goodMovementId])
    await storeCollection(server, goodMovementId, {
      orgId: otherOrganisationId
    })

    const { statusCode, result } = await cancelCollection()

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual(
      `Movement ID not recognised: ${goodMovementId}`
    )
    expect(
      await collectionService.findCollectionRecord(server.db, goodMovementId)
    ).toMatchObject({ orgId: otherOrganisationId, revision: 0 })
  })

  test("isn't a 410 because another organisation cancelled its Collection for the Movement", async ({
    server,
    cancelCollection
  }) => {
    await storeMovements(server, [goodMovementId])
    await storeCollection(server, goodMovementId, {
      orgId: otherOrganisationId
    })
    await storeCollectionCancellation(server, goodMovementId)
    // Cancelled by the organisation that recorded it
    await server.db
      .collection(collectionName('requests'))
      .updateMany(
        { method: 'DELETE' },
        { $set: { orgId: otherOrganisationId } }
      )

    const { statusCode, result } = await cancelCollection()

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual(
      `No Collection has been recorded for Movement ${goodMovementId}`
    )
  })

  test('returns a 409, storing nothing, when another request changed the Collection at the same time', async ({
    server,
    storedCollection,
    cancelCollection
  }) => {
    vi.spyOn(collectionService, 'cancelCollectionRecord').mockRejectedValue(
      new ConcurrentChangeError()
    )

    const { statusCode } = await cancelCollection()

    expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
    expect(
      await version.requests.findRequestRecord(server.db, traceId)
    ).toBeNull()
  })

  test('returns a 500 when storing the cancellation fails', async ({
    storedCollection,
    cancelCollection
  }) => {
    vi.spyOn(collectionService, 'cancelCollectionRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await cancelCollection()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    server,
    storedCollection,
    cancelCollection
  }) => {
    const { statusCode, result } = await cancelCollection({ headers: {} })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
    expect(await readCollection(server, goodMovementId)).toEqual(
      storedCollection
    )
  })

  test('returns a 400 when the movementId is not in the ID format', async ({
    cancelCollection
  }) => {
    const { statusCode, result } = await cancelCollection({
      movementId: 'NONEXISTENT'
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      expect.objectContaining({ pointer: '/movementId' })
    ])
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'DELETE',
      url: `/${apiVersion}/movements/${goodMovementId}/collection`,
      headers: { ...forwardedHeaders, 'x-reason': xReason }
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
