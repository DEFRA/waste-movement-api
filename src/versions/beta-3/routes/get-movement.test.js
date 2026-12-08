import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import { forwardedHeaders } from '#test/data/organisation-headers.js'
import { hazardousWasteItem } from '../schemas/test-helpers.js'
import {
  movementPayload,
  storeCancelledMovement,
  storeMovements,
  storeMovementUpdate
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const movementService = version.movements

// Not in HTTP_STATUS
const HTTP_STATUS_GONE = 410
const traceId = 'get-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const test = routeTest.extend({
  // Requests a Movement. Background: they are authenticated and have a valid
  // API Code.
  getMovement: async ({ server }, use) => {
    await use((movementId = goodMovementId, headers = forwardedHeaders) =>
      server.inject({
        method: 'GET',
        url: `/${apiVersion}/movements/${movementId}`,
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...headers
        }
      })
    )
  },

  // Expects the Movement not to be returned, as for an ID never issued
  expectNotRecognised: async ({ getMovement }, use) => {
    await use(async (movementId = goodMovementId) => {
      const { statusCode, result } = await getMovement(movementId)

      expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      expect(result).toEqual({
        type: `${expectedTypeBase}not-found`,
        title: 'Not Found',
        detail: `Movement ID not recognised: ${movementId}`,
        instance: `/${apiVersion}/movements/${movementId}`,
        requestId: traceId
      })
    })
  }
})

describe(`get movement Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds its Movements
  const clearMovements = ({ server }) =>
    Promise.all(
      ['movements', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearMovements)
  test.afterEach(clearMovements)

  describe('Feature: Retrieving a Movement', () => {
    describe('Scenario: Movement details are successfully returned', () => {
      test('returns the Movement with all the details they submitted', async ({
        server,
        getMovement
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload
        })
        const stored = await movementService.getMovementRecord(
          server.db,
          goodMovementId
        )

        const { statusCode, result, headers } = await getMovement()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(headers['x-request-id']).toEqual(traceId)
        expect(result).toEqual({
          data: movementPayload,
          meta: {
            revision: 1,
            createdAt: stored.createdAt.toISOString(),
            updatedAt: stored.createdAt.toISOString()
          }
        })
      })
    })

    describe('Scenario: The latest version is returned after a correction', () => {
      test('returns the updated version, saying which version it is and when it was last changed', async ({
        server,
        getMovement
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload
        })
        const updated = { ...movementPayload, wasteItems: [hazardousWasteItem] }
        const { createdAt, updatedAt } = await storeMovementUpdate(
          server,
          goodMovementId,
          updated
        )

        const { statusCode, result } = await getMovement()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(result).toEqual({
          data: updated,
          meta: {
            revision: 2,
            createdAt: createdAt.toISOString(),
            updatedAt: updatedAt.toISOString()
          }
        })
      })
    })

    describe("Scenario: A cancelled Movement isn't returned", () => {
      test('returns a 410, saying the Movement has been cancelled', async ({
        server,
        getMovement
      }) => {
        await storeCancelledMovement(server, goodMovementId)

        const { statusCode, result } = await getMovement()

        expect(statusCode).toEqual(HTTP_STATUS_GONE)
        expect(result).toEqual({
          type: `${expectedTypeBase}gone`,
          title: 'Gone',
          detail: `Movement ${goodMovementId} has been cancelled`,
          instance: `/${apiVersion}/movements/${goodMovementId}`,
          requestId: traceId
        })
      })
    })

    describe("Scenario: A record isn't returned when they aren't permitted to see it", () => {
      test("returns another organisation's Movement as not recognised, in the same way as an ID never issued", async ({
        server,
        getMovement,
        expectNotRecognised
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload,
          orgId: otherOrganisationId
        })

        await expectNotRecognised()

        const unissued = await getMovement('25HRA0B9')
        const othersOrg = await getMovement()
        expect(othersOrg.result).toEqual({
          ...unissued.result,
          detail: unissued.result.detail.replace('25HRA0B9', goodMovementId),
          instance: unissued.result.instance.replace('25HRA0B9', goodMovementId)
        })
      })
    })

    describe("Scenario: A record isn't returned when it is not recognised", () => {
      test('returns a 404, saying the Movement ID is not recognised', async ({
        expectNotRecognised
      }) => {
        await expectNotRecognised('25HRA0B9')
      })
    })
  })

  test('returns a 400 when the movementId is not in the ID format', async ({
    getMovement
  }) => {
    const { statusCode, result } = await getMovement('NONEXISTENT')

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      expect.objectContaining({ pointer: '/movementId' })
    ])
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    getMovement
  }) => {
    const getMovementRecordSpy = vi.spyOn(movementService, 'getMovementRecord')

    const { statusCode, result } = await getMovement(goodMovementId, {})

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: 'the API Code supplied is invalid',
      instance: `/${apiVersion}/movements/${goodMovementId}`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
    expect(getMovementRecordSpy).toHaveBeenCalledTimes(0)
  })

  test('returns a 500 when looking up the movement fails', async ({
    getMovement
  }) => {
    vi.spyOn(movementService, 'getMovementRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await getMovement()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the request that left it as it is is missing', async ({
    server,
    getMovement
  }) => {
    await storeMovements(server, [goodMovementId])
    await server.db.collection(collectionName('requests')).deleteMany({})

    const { statusCode } = await getMovement()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server,
    getMovement
  }) => {
    await storeMovements(server, [goodMovementId], {
      payload: movementPayload
    })
    breakNextResponse(server, (body) => ({ ...body, meta: undefined }))

    const { statusCode } = await getMovement()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'GET',
      url: `/${apiVersion}/movements/${goodMovementId}`,
      headers: forwardedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
