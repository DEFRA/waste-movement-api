import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import {
  forwardedClient,
  forwardedHeaders,
  organisationHeaders
} from '#test/data/organisation-headers.js'
import { fromPayload } from '#/common/data/payload.js'
import { ConcurrentChangeError } from '#/common/data/entity-store.js'
import {
  readReceipt,
  receiptKinds,
  storeDelivery,
  storeReceiptCancellation
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const receiptService = version.receipts

const traceId = 'cancel-receipt-trace-id-123'
const goodDeliveryId = '25KMT4Z9'
const unissuedDeliveryId = '25KMT9Z9'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
// As sent, an RFC 9651 Display String, and as stored, decoded
const xReason = '%"Receipt recorded by mistake."'
const reason = 'Receipt recorded by mistake.'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

describe(`cancel receipt Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['deliveries', 'receipts', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )

  describe.each(receiptKinds)('for $name', (kind) => {
    const test = routeTest.extend({
      // Cancels the Receipt. Background: they are authenticated and have a
      // valid API Code. The reason goes in `x-reason`, left out when it's
      // null.
      cancelReceipt: async ({ server }, use) => {
        await use(
          ({
            deliveryId = goodDeliveryId,
            reason: sentReason = xReason,
            headers = forwardedHeaders,
            payload
          } = {}) =>
            server.inject({
              method: 'DELETE',
              url: kind.url(deliveryId),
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

      // Given they have a Receipt
      storedReceipt: async ({ server }, use) => {
        await kind.store(server, goodDeliveryId)
        await use(await readReceipt(server, goodDeliveryId))
      },

      // Expects the Receipt not to be cancelled, with these errors
      expectNotCancelled: async ({ server, cancelReceipt }, use) => {
        await use(async (options, errors) => {
          const cancelSpy = vi.spyOn(receiptService, 'cancelReceiptRecord')
          const before = await readReceipt(server, goodDeliveryId)

          const { statusCode, result } = await cancelReceipt(options)

          expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
          expect(result.errors).toEqual(errors)
          expect(cancelSpy).toHaveBeenCalledTimes(0)
          expect(await readReceipt(server, goodDeliveryId)).toEqual(before)
        })
      },

      // Expects nothing to be cancelled, with a 404 with this detail
      expectNotFound: async ({ server, cancelReceipt }, use) => {
        await use(async (detail, deliveryId = goodDeliveryId) => {
          const cancelSpy = vi.spyOn(receiptService, 'cancelReceiptRecord')

          const { statusCode, result } = await cancelReceipt({ deliveryId })

          expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
          expect(result).toEqual({
            type: `${expectedTypeBase}not-found`,
            title: 'Not Found',
            detail,
            instance: kind.url(deliveryId),
            requestId: traceId
          })
          expect(cancelSpy).toHaveBeenCalledTimes(0)
          expect(
            await version.requests.findRequestRecord(server.db, traceId)
          ).toBeNull()
        })
      }
    })
    test.beforeEach(clearStored)
    test.afterEach(clearStored)

    describe('Feature: Cancelling a Receipt', () => {
      describe('Scenario: A Receipt is cancelled', () => {
        test('cancels the Receipt when a valid x-reason is provided, removing it and keeping its request and history', async ({
          server,
          storedReceipt,
          cancelReceipt
        }) => {
          const { statusCode, payload, headers } = await cancelReceipt()

          expect(statusCode).toEqual(HTTP_STATUS.NO_CONTENT)
          expect(payload).toEqual('')
          expect(headers['x-request-id']).toEqual(traceId)

          const { receipt } = storedReceipt
          expect(
            await receiptService.findReceiptRecord(server.db, goodDeliveryId)
          ).toBeNull()
          expect(
            await version.history.findEntityHistory(
              server.db,
              'receipt',
              receipt._id
            )
          ).toEqual([
            storedReceipt.history[0],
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
            orgId: receipt.orgId,
            method: 'DELETE',
            path: kind.path,
            params: { deliveryId: goodDeliveryId }
          })
          // A DELETE sends no body
          expect(fromPayload(request.payload)).toBeNull()
        })

        test('leaves its Delivery as it was', async ({
          server,
          storedReceipt,
          cancelReceipt
        }) => {
          const before = await version.deliveries.findDeliverySummary(
            server.db,
            goodDeliveryId
          )

          await cancelReceipt()

          expect(
            await version.deliveries.findDeliverySummary(
              server.db,
              goodDeliveryId
            )
          ).toEqual(before)
        })
      })

      describe("Scenario: A Receipt isn't cancelled without a valid x-reason", () => {
        test('rejects the cancellation, saying the x-reason is required', async ({
          storedReceipt,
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
            { storedReceipt, expectNotCancelled }
          ) => {
            await expectNotCancelled({ reason: sentReason }, [
              expect.objectContaining({ errorType, pointer: '/x-reason' })
            ])
          }
        )
      })

      describe("Scenario: A Receipt isn't cancelled when the request has a body", () => {
        test.for([
          ['a JSON object', { reason: 'Recorded by mistake' }],
          ['an empty JSON object', {}]
        ])(
          'returns a 400 Bad Request, cancelling nothing, for %s',
          async ([, payload], { server, storedReceipt, cancelReceipt }) => {
            const cancelSpy = vi.spyOn(receiptService, 'cancelReceiptRecord')

            const { statusCode, result } = await cancelReceipt({ payload })

            expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
            expect(result).toEqual({
              type: `${expectedTypeBase}bad-request`,
              title: 'Bad Request',
              detail: 'The request must not have a body',
              instance: kind.url(goodDeliveryId),
              requestId: traceId
            })
            expect(cancelSpy).toHaveBeenCalledTimes(0)
            expect(await readReceipt(server, goodDeliveryId)).toEqual(
              storedReceipt
            )
          }
        )
      })

      describe("Scenario: A Receipt isn't cancelled when it is not recognised", () => {
        test('cancels nothing for a Delivery ID that has not been issued', async ({
          expectNotFound
        }) => {
          await expectNotFound(
            `Delivery ID not recognised: ${unissuedDeliveryId}`,
            unissuedDeliveryId
          )
        })

        test("cancels nothing for another organisation's Receipt, as for an ID never issued", async ({
          server,
          expectNotFound
        }) => {
          await kind.store(server, goodDeliveryId, {
            orgId: otherOrganisationId
          })

          await expectNotFound(`Delivery ID not recognised: ${goodDeliveryId}`)

          expect(
            await receiptService.findReceiptRecord(server.db, goodDeliveryId)
          ).toMatchObject({ orgId: otherOrganisationId, revision: 0 })
        })

        test('cancels nothing for the other kind of Receipt, as for an ID never issued', async ({
          server,
          expectNotFound
        }) => {
          const otherKind = receiptKinds.find(
            ({ undocumented }) => undocumented !== kind.undocumented
          )
          await otherKind.store(server, goodDeliveryId)

          await expectNotFound(`Delivery ID not recognised: ${goodDeliveryId}`)

          expect(
            await receiptService.findReceiptRecord(server.db, goodDeliveryId)
          ).toMatchObject({ revision: 0 })
        })
      })

      describe("Scenario: A Receipt isn't cancelled twice", () => {
        test('returns a 404, saying no Receipt has been recorded, storing nothing', async ({
          server,
          expectNotFound
        }) => {
          await kind.store(server, goodDeliveryId)
          await storeReceiptCancellation(server, goodDeliveryId, kind)

          await expectNotFound(
            `No Receipt has been recorded for Delivery ${goodDeliveryId}`
          )
        })
      })
    })

    test('returns a 409, storing nothing, when another request changed the Receipt at the same time', async ({
      server,
      storedReceipt,
      cancelReceipt
    }) => {
      vi.spyOn(receiptService, 'cancelReceiptRecord').mockRejectedValue(
        new ConcurrentChangeError()
      )

      const { statusCode, result } = await cancelReceipt()

      expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
      expect(result).toMatchObject({
        title: 'Conflict',
        detail: expect.stringContaining('changed by another request')
      })
      expect(
        await version.requests.findRequestRecord(server.db, traceId)
      ).toBeNull()
    })

    test('returns a 500 when cancelling fails', async ({
      storedReceipt,
      cancelReceipt
    }) => {
      vi.spyOn(receiptService, 'cancelReceiptRecord').mockRejectedValue(
        new Error('Database connection failed')
      )

      const { statusCode } = await cancelReceipt()

      expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    })

    test('is a 500, cancelling nothing, when no software provider was forwarded', async ({
      server,
      storedReceipt,
      cancelReceipt
    }) => {
      const { statusCode } = await cancelReceipt({
        headers: organisationHeaders
      })

      expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
      expect(await readReceipt(server, goodDeliveryId)).toEqual(storedReceipt)
    })

    test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
      server,
      storedReceipt,
      cancelReceipt
    }) => {
      const { statusCode, result } = await cancelReceipt({ headers: {} })

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.detail).toEqual('the API Code supplied is invalid')
      expect(await readReceipt(server, goodDeliveryId)).toEqual(storedReceipt)
    })

    test('returns a 400 when the deliveryId is not in the ID format', async ({
      cancelReceipt
    }) => {
      const { statusCode, result } = await cancelReceipt({
        deliveryId: 'NONEXISTENT'
      })

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual([
        expect.objectContaining({ pointer: '/deliveryId' })
      ])
    })

    test('should return 401 when request is unauthenticated', async ({
      server
    }) => {
      const { statusCode } = await server.inject({
        method: 'DELETE',
        url: kind.url(goodDeliveryId),
        headers: { ...forwardedHeaders, 'x-reason': xReason }
      })

      expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
    })
  })

  // Only a Receipt recorded against a Delivery has one without it
  describe("Scenario: A Receipt isn't cancelled when none has been recorded for their Delivery", () => {
    const test = routeTest.extend({})
    test.beforeEach(clearStored)
    test.afterEach(clearStored)

    test('returns a 404, saying no Receipt has been recorded', async ({
      server
    }) => {
      await storeDelivery(server, goodDeliveryId, ['25HRA0B2'])

      const { statusCode, result } = await server.inject({
        method: 'DELETE',
        url: receiptKinds[0].url(goodDeliveryId),
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          'x-reason': xReason,
          ...forwardedHeaders
        }
      })

      expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      expect(result.detail).toEqual(
        `No Receipt has been recorded for Delivery ${goodDeliveryId}`
      )
    })
  })
})
