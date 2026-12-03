import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import {
  forwardedClient,
  forwardedHeaders
} from '#test/data/organisation-headers.js'
import {
  movementPayload,
  storeCancelledMovement,
  storeMovements
} from '../data/test-helpers.js'
import { ConcurrentChangeError } from '../data/movements.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const movementService = version.movements

// Not in HTTP_STATUS
const HTTP_STATUS_GONE = 410
const traceId = 'cancel-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
const reason = 'Created twice by mistake'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const test = routeTest.extend({
  // Cancels a Movement. Background: they are authenticated and have a valid
  // API Code. The reason goes in `x-reason`, left out when it's null.
  cancelMovement: async ({ server }, use) => {
    await use(
      ({
        movementId = goodMovementId,
        xReason = reason,
        headers = forwardedHeaders
      } = {}) =>
        server.inject({
          method: 'DELETE',
          url: `/${apiVersion}/movements/${movementId}`,
          headers: {
            'x-cdp-request-id': traceId,
            Authorization: `Basic ${requestBasicAuthTest1}`,
            ...headers,
            ...(xReason === null ? {} : { 'x-reason': xReason })
          }
        })
    )
  },

  // Given they have a Movement
  storedMovement: async ({ server }, use) => {
    await storeMovements(server.db, [goodMovementId], {
      payload: movementPayload
    })
    await use(
      await movementService.getMovementRecord(server.db, goodMovementId)
    )
  },

  // The Movement as stored now
  readBack: async ({ server }, use) => {
    await use((movementId = goodMovementId) =>
      movementService.getMovementRecord(server.db, movementId)
    )
  },

  // Expects the Movement not to be cancelled, with these errors
  expectNotCancelled: async ({ cancelMovement, readBack }, use) => {
    await use(async (options, errors) => {
      const cancelSpy = vi.spyOn(movementService, 'cancelMovementRecord')

      const { statusCode, result } = await cancelMovement(options)

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(errors)
      expect(cancelSpy).toHaveBeenCalledTimes(0)
      expect((await readBack()).isCancelled).toBe(false)
    })
  }
})

describe(`cancel movement Route Tests version: ${apiVersion}`, () => {
  test.beforeEach(async ({ server }) => {
    await server.db.collection(collectionName('movements')).deleteMany({})
    await server.db
      .collection(collectionName('movement-history'))
      .deleteMany({})
  })

  describe('Feature: Cancelling a Movement', () => {
    describe('Scenario: A Movement is cancelled', () => {
      test('cancels the Movement when a valid x-reason is provided, keeping every version', async ({
        server,
        storedMovement,
        cancelMovement,
        readBack
      }) => {
        const { statusCode, result, headers } = await cancelMovement()

        expect(statusCode).toEqual(HTTP_STATUS.OK)
        expect(headers['x-request-id']).toEqual(traceId)
        expect(result).toEqual({
          data: { movementId: goodMovementId, revision: 1 },
          validation: { warnings: [] }
        })
        expect(await readBack()).toEqual({
          ...storedMovement,
          revision: 1,
          updatedAt: expect.any(Date),
          // The cancelling request's
          requestId: traceId,
          ...forwardedClient,
          isCancelled: true,
          reasonForChange: reason
        })
        expect(
          await movementService.findMovementHistory(server.db, goodMovementId)
        ).toEqual([{ ...storedMovement, _id: expect.anything() }])
      })
    })

    describe("Scenario: A Movement isn't cancelled when x-reason is not provided", () => {
      test('rejects the cancellation, saying the x-reason is required', async ({
        storedMovement,
        expectNotCancelled
      }) => {
        await expectNotCancelled({ xReason: null }, [
          {
            errorType: 'NotProvided',
            message: "'x-reason' is required",
            pointer: '/x-reason'
          }
        ])
      })

      test.for([
        ['empty', '', "'x-reason' must not be blank", 'InvalidValue'],
        ['blank', '   ', "'x-reason' must not be blank", 'InvalidValue'],
        [
          'too long',
          'a'.repeat(5001),
          "'x-reason' must NOT have more than 5000 characters",
          'OutOfRange'
        ]
      ])(
        'rejects the cancellation, saying the x-reason is invalid when it is %s',
        async (
          [, xReason, message, errorType],
          { storedMovement, expectNotCancelled }
        ) => {
          await expectNotCancelled({ xReason }, [
            { errorType, message, pointer: '/x-reason' }
          ])
        }
      )
    })

    describe("Scenario: A Movement isn't cancelled twice", () => {
      test('returns a 410, saying the Movement has already been cancelled', async ({
        server,
        cancelMovement,
        readBack
      }) => {
        const cancelled = await storeCancelledMovement(server, goodMovementId)

        const { statusCode, result } = await cancelMovement()

        expect(statusCode).toEqual(HTTP_STATUS_GONE)
        expect(result).toEqual({
          type: `${expectedTypeBase}gone`,
          title: 'Gone',
          detail: `Movement ${goodMovementId} has already been cancelled`,
          instance: `/${apiVersion}/movements/${goodMovementId}`,
          requestId: traceId
        })
        expect(await readBack()).toEqual(cancelled)
      })
    })
  })

  test('returns a 404 for a Movement ID that has not been issued', async ({
    cancelMovement
  }) => {
    const { statusCode, result } = await cancelMovement({
      movementId: '25HRA0B9'
    })

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual('Movement ID not recognised: 25HRA0B9')
  })

  test("returns a 404, cancelling nothing, for another organisation's Movement", async ({
    server,
    cancelMovement,
    readBack
  }) => {
    await storeMovements(server.db, [goodMovementId], {
      payload: movementPayload,
      orgId: otherOrganisationId
    })

    const { statusCode, result } = await cancelMovement()

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual(
      `Movement ID not recognised: ${goodMovementId}`
    )
    expect((await readBack()).isCancelled).toBe(false)
  })

  test('returns a 409 when another request changed the Movement at the same time', async ({
    storedMovement,
    cancelMovement
  }) => {
    vi.spyOn(movementService, 'cancelMovementRecord').mockRejectedValue(
      new ConcurrentChangeError(goodMovementId)
    )

    const { statusCode } = await cancelMovement()

    expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
  })

  test('returns a 500 when storing the cancellation fails', async ({
    storedMovement,
    cancelMovement
  }) => {
    vi.spyOn(movementService, 'cancelMovementRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await cancelMovement()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    storedMovement,
    cancelMovement,
    readBack
  }) => {
    const { statusCode, result } = await cancelMovement({ headers: {} })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
    expect((await readBack()).isCancelled).toBe(false)
  })

  test('returns a 400 when the movementId is not in the ID format', async ({
    cancelMovement
  }) => {
    const { statusCode, result } = await cancelMovement({
      movementId: 'NONEXISTENT'
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      expect.objectContaining({ pointer: '/movementId' })
    ])
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server,
    storedMovement,
    cancelMovement
  }) => {
    breakNextResponse(server, (body) => ({ ...body, data: 'not-an-object' }))

    const { statusCode } = await cancelMovement()

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'DELETE',
      url: `/${apiVersion}/movements/${goodMovementId}`,
      headers: { ...forwardedHeaders, 'x-reason': reason }
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
