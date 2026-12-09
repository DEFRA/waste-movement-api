import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import { forwardedHeaders } from '#test/data/organisation-headers.js'
import {
  brokerOrDealerEntry,
  supportingReference
} from '../schemas/test-helpers.js'
import {
  collectionPayload,
  storeCollection,
  storeCollectionCancellation,
  storeCollectionUpdate,
  storeMovements
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const collectionService = version.collections

// Not in HTTP_STATUS
const HTTP_STATUS_GONE = 410
const traceId = 'get-collection-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

// Every detail a Collection can have
const fullCollectionPayload = {
  ...collectionPayload,
  brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] },
  supportingReferences: [supportingReference],
  specialHandlingRequirements: 'Handle with care and keep upright.'
}

const test = routeTest.extend({
  // Requests a Movement's Collection. Background: they are authenticated and
  // have a valid API Code.
  getCollection: async ({ server }, use) => {
    await use((movementId = goodMovementId, headers = forwardedHeaders) =>
      server.inject({
        method: 'GET',
        url: `/${apiVersion}/movements/${movementId}/collection`,
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...headers
        }
      })
    )
  },

  // Expects the Collection not to be returned, as for an ID never issued
  expectNotRecognised: async ({ getCollection }, use) => {
    await use(async (movementId = goodMovementId) => {
      const { statusCode, result } = await getCollection(movementId)

      expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      expect(result).toEqual({
        type: `${expectedTypeBase}not-found`,
        title: 'Not Found',
        detail: `Movement ID not recognised: ${movementId}`,
        instance: `/${apiVersion}/movements/${movementId}/collection`,
        requestId: traceId
      })
    })
  }
})

describe(`get collection Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['movements', 'collections', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearStored)
  test.afterEach(clearStored)

  describe('Feature: Retrieving a Collection', () => {
    describe('Scenario: Collection details are successfully returned', () => {
      test('returns the Collection with all the details they submitted', async ({
        server,
        getCollection
      }) => {
        await storeMovements(server, [goodMovementId])
        const stored = await storeCollection(server, goodMovementId, {
          payload: fullCollectionPayload
        })

        const { statusCode, result, headers } = await getCollection()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(headers['x-request-id']).toEqual(traceId)
        expect(result).toEqual({
          data: fullCollectionPayload,
          meta: {
            revision: 1,
            createdAt: stored.createdAt.toISOString(),
            updatedAt: stored.createdAt.toISOString()
          }
        })
      })
    })

    describe('Scenario: The latest version is returned after a correction', () => {
      test('returns the corrected version, saying which version it is and when it was last changed', async ({
        server,
        getCollection
      }) => {
        await storeMovements(server, [goodMovementId])
        await storeCollection(server, goodMovementId)
        const corrected = {
          ...collectionPayload,
          collectionDateTime: '2026-01-15T10:15:00Z'
        }
        const { createdAt, updatedAt } = await storeCollectionUpdate(
          server,
          goodMovementId,
          corrected
        )

        const { statusCode, result } = await getCollection()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result).toEqual({
          data: corrected,
          meta: {
            revision: 2,
            createdAt: createdAt.toISOString(),
            updatedAt: updatedAt.toISOString()
          }
        })
      })
    })

    describe("Scenario: A cancelled Collection isn't returned", () => {
      test('returns a 410, saying the Collection has been cancelled', async ({
        server,
        getCollection
      }) => {
        await storeMovements(server, [goodMovementId])
        await storeCollection(server, goodMovementId)
        await storeCollectionCancellation(server, goodMovementId)

        const { statusCode, result } = await getCollection()

        expect(statusCode).toEqual(HTTP_STATUS_GONE)
        expect(result).toEqual({
          type: `${expectedTypeBase}gone`,
          title: 'Gone',
          detail: `The Collection for Movement ${goodMovementId} has been cancelled`,
          instance: `/${apiVersion}/movements/${goodMovementId}/collection`,
          requestId: traceId
        })
      })

      test('returns the new Collection once one is recorded again', async ({
        server,
        getCollection
      }) => {
        await storeMovements(server, [goodMovementId])
        await storeCollection(server, goodMovementId)
        await storeCollectionCancellation(server, goodMovementId)
        await storeCollection(server, goodMovementId, {
          payload: fullCollectionPayload
        })

        const { statusCode, result } = await getCollection()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result.data).toEqual(fullCollectionPayload)
        expect(result.meta.revision).toEqual(1)
      })
    })

    describe("Scenario: A record isn't returned when they aren't permitted to see it", () => {
      test("returns another organisation's Collection as not recognised, in the same way as an ID never issued", async ({
        server,
        getCollection,
        expectNotRecognised
      }) => {
        await storeMovements(server, [goodMovementId])
        await storeCollection(server, goodMovementId, {
          orgId: otherOrganisationId
        })

        await expectNotRecognised()

        const unissued = await getCollection('25HRA0B9')
        const othersOrg = await getCollection()
        expect(othersOrg.result).toEqual({
          ...unissued.result,
          detail: unissued.result.detail.replace('25HRA0B9', goodMovementId),
          instance: unissued.result.instance.replace('25HRA0B9', goodMovementId)
        })
      })

      test("returns a Collection for another organisation's Movement, with none recorded, as not recognised", async ({
        server,
        expectNotRecognised
      }) => {
        await storeMovements(server, [goodMovementId], {
          orgId: otherOrganisationId
        })

        await expectNotRecognised()
      })
    })

    describe("Scenario: A record isn't returned when it is not recognised", () => {
      test('returns a 404, saying the Movement ID is not recognised', async ({
        expectNotRecognised
      }) => {
        await expectNotRecognised('25HRA0B9')
      })
    })

    describe("Scenario: A Collection isn't returned before it is recorded", () => {
      test('returns a 404, saying no Collection has been recorded', async ({
        server,
        getCollection
      }) => {
        await storeMovements(server, [goodMovementId])

        const { statusCode, result } = await getCollection()

        expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
        expect(result).toEqual({
          type: `${expectedTypeBase}not-found`,
          title: 'Not Found',
          detail: `No Collection has been recorded for Movement ${goodMovementId}`,
          instance: `/${apiVersion}/movements/${goodMovementId}/collection`,
          requestId: traceId
        })
      })
    })
  })

  test('returns a 400 when the movementId is not in the ID format', async ({
    getCollection
  }) => {
    const { statusCode, result } = await getCollection('NONEXISTENT')

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      expect.objectContaining({ pointer: '/movementId' })
    ])
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    getCollection
  }) => {
    const findCollectionRecordSpy = vi.spyOn(
      collectionService,
      'findCollectionRecord'
    )

    const { statusCode, result } = await getCollection(goodMovementId, {})

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
    expect(findCollectionRecordSpy).toHaveBeenCalledTimes(0)
  })

  test('returns a 500 when looking up the Collection fails', async ({
    getCollection
  }) => {
    vi.spyOn(collectionService, 'findCollectionRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await getCollection()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the request that left it as it is is missing', async ({
    server,
    getCollection
  }) => {
    await storeCollection(server, goodMovementId)
    await server.db.collection(collectionName('requests')).deleteMany({})

    const { statusCode } = await getCollection()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server,
    getCollection
  }) => {
    await storeCollection(server, goodMovementId)
    breakNextResponse(server, (body) => ({ ...body, meta: undefined }))

    const { statusCode } = await getCollection()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'GET',
      url: `/${apiVersion}/movements/${goodMovementId}/collection`,
      headers: forwardedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
