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
  movementPayload,
  readMovement,
  storeCancelledMovement,
  storeMovements
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const movementService = version.movements

// Not in HTTP_STATUS
const HTTP_STATUS_GONE = 410
const traceId = 'cancel-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
// As sent, an RFC 9651 Display String, and as stored, decoded
const xReason = '%"Movement booked twice by mistake."'
const reason = 'Movement booked twice by mistake.'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const test = routeTest.extend({
  // Cancels a Movement. Background: they are authenticated and have a valid
  // API Code. The reason goes in `x-reason`, left out when it's null.
  cancelMovement: async ({ server }, use) => {
    await use(
      ({
        movementId = goodMovementId,
        reason: sentReason = xReason,
        headers = forwardedHeaders,
        payload
      } = {}) =>
        server.inject({
          method: 'DELETE',
          url: `/${apiVersion}/movements/${movementId}`,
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

  // Given they have a Movement
  storedMovement: async ({ server }, use) => {
    await storeMovements(server, [goodMovementId], {
      payload: movementPayload
    })
    await use(await readMovement(server, goodMovementId))
  },

  // Expects the Movement not to be cancelled, with these errors
  expectNotCancelled: async ({ server, cancelMovement }, use) => {
    await use(async (options, errors) => {
      const cancelSpy = vi.spyOn(movementService, 'cancelMovementRecord')
      const before = await readMovement(server, goodMovementId)

      const { statusCode, result } = await cancelMovement(options)

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(errors)
      expect(cancelSpy).toHaveBeenCalledTimes(0)
      expect(await readMovement(server, goodMovementId)).toEqual(before)
    })
  }
})

describe(`cancel movement Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds its Movements
  const clearMovements = ({ server }) =>
    Promise.all(
      ['movements', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearMovements)
  test.afterEach(clearMovements)

  describe('Feature: Cancelling a Movement', () => {
    describe('Scenario: A Movement is cancelled', () => {
      test('cancels the Movement when a valid x-reason is provided, keeping it and its history', async ({
        server,
        storedMovement,
        cancelMovement
      }) => {
        const { statusCode, payload, headers } = await cancelMovement()

        expect(statusCode).toEqual(HTTP_STATUS.NO_CONTENT)
        expect(payload).toEqual('')
        expect(headers['x-request-id']).toEqual(traceId)

        const { movement, history } = await readMovement(server, goodMovementId)
        expect(movement).toEqual({
          ...storedMovement.movement,
          revision: 1,
          updatedAt: expect.any(Date),
          isCancelled: true
        })
        expect(history).toEqual([
          storedMovement.history[0],
          expect.objectContaining({
            revision: 1,
            action: 'cancelled',
            requestId: traceId,
            reason,
            createdAt: movement.updatedAt
          })
        ])

        const request = await version.requests.findRequestRecord(
          server.db,
          traceId
        )
        expect(request).toMatchObject({
          ...forwardedClient,
          method: 'DELETE',
          path: `/${apiVersion}/movements/{movementId}`,
          params: { movementId: goodMovementId }
        })
        // A DELETE sends no body
        expect(fromPayload(request.payload)).toBeNull()
      })
    })

    describe("Scenario: A Movement isn't cancelled when x-reason is not provided", () => {
      test('rejects the cancellation, saying the x-reason is required', async ({
        storedMovement,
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
        ['not a Display String', 'Booked twice', 'InvalidFormat'],
        ['blank', '%"   "', 'InvalidValue'],
        ['too long', `%"${'a'.repeat(281)}"`, 'OutOfRange']
      ])(
        'rejects the cancellation, saying the x-reason is invalid when it is %s',
        async (
          [, sentReason, errorType],
          { storedMovement, expectNotCancelled }
        ) => {
          await expectNotCancelled({ reason: sentReason }, [
            expect.objectContaining({ errorType, pointer: '/x-reason' })
          ])
        }
      )
    })

    describe("Scenario: A Movement isn't cancelled when the request has a body", () => {
      test.for([
        ['a JSON object', { reason: 'Booked twice' }],
        ['an empty JSON object', {}]
      ])(
        'returns a 400 Bad Request, cancelling nothing, for %s',
        async ([, payload], { server, storedMovement, cancelMovement }) => {
          const cancelSpy = vi.spyOn(movementService, 'cancelMovementRecord')

          const { statusCode, result } = await cancelMovement({ payload })

          expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
          expect(result).toEqual({
            type: `${expectedTypeBase}bad-request`,
            title: 'Bad Request',
            detail: 'The request must not have a body',
            instance: `/${apiVersion}/movements/${goodMovementId}`,
            requestId: traceId
          })
          expect(cancelSpy).toHaveBeenCalledTimes(0)
          expect(await readMovement(server, goodMovementId)).toEqual(
            storedMovement
          )
        }
      )
    })

    describe("Scenario: A Movement isn't cancelled twice", () => {
      test('returns a 410, saying the Movement has already been cancelled', async ({
        server,
        cancelMovement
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
        expect(
          await movementService.getMovementRecord(server.db, goodMovementId)
        ).toEqual(cancelled)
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
    cancelMovement
  }) => {
    await storeMovements(server, [goodMovementId], {
      orgId: otherOrganisationId
    })

    const { statusCode, result } = await cancelMovement()

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result.detail).toEqual(
      `Movement ID not recognised: ${goodMovementId}`
    )
    expect(
      (await readMovement(server, goodMovementId)).movement.isCancelled
    ).toBe(false)
  })

  test('returns a 409, storing nothing, when another request changed the Movement at the same time', async ({
    server,
    storedMovement,
    cancelMovement
  }) => {
    vi.spyOn(movementService, 'cancelMovementRecord').mockRejectedValue(
      new ConcurrentChangeError()
    )

    const { statusCode } = await cancelMovement()

    expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
    expect(
      await version.requests.findRequestRecord(server.db, traceId)
    ).toBeNull()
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
    server,
    storedMovement,
    cancelMovement
  }) => {
    const { statusCode, result } = await cancelMovement({ headers: {} })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
    expect(await readMovement(server, goodMovementId)).toEqual(storedMovement)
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

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'DELETE',
      url: `/${apiVersion}/movements/${goodMovementId}`,
      headers: { ...forwardedHeaders, 'x-reason': xReason }
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
