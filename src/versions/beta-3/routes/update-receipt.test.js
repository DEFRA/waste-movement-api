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
  readReceipt,
  receiptKinds,
  storeDelivery,
  storeReceiptCancellation
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const receiptService = version.receipts

const traceId = 'update-receipt-trace-id-123'
const goodDeliveryId = '25KMT4Z9'
const unissuedDeliveryId = '25KMT9Z9'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
// As sent, an RFC 9651 Display String, and as stored, decoded
const xReason = '%"Receipt time corrected, d%c5%b5r gwastraff"'
const reason = 'Receipt time corrected, dŵr gwastraff'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

describe(`update receipt Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['deliveries', 'receipts', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )

  describe.each(receiptKinds)('for $name', (kind) => {
    const test = routeTest.extend({
      // Updates the Receipt. Background: they are authenticated and have a
      // valid API Code. The reason goes in `x-reason`, left out when it's
      // null.
      updateReceipt: async ({ server }, use) => {
        await use(
          (
            payload,
            {
              deliveryId = goodDeliveryId,
              reason: sentReason = xReason,
              headers = forwardedHeaders
            } = {}
          ) =>
            server.inject({
              method: 'PUT',
              url: kind.url(deliveryId),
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

      // Given they have a Receipt
      storedReceipt: async ({ server }, use) => {
        await kind.store(server, goodDeliveryId)
        await use(await readReceipt(server, goodDeliveryId))
      },

      // Expects the Receipt to be updated to its next revision with the
      // payload
      expectUpdated: async ({ server, updateReceipt }, use) => {
        await use(async (payload, options) => {
          const { statusCode, result, headers } = await updateReceipt(
            payload,
            options
          )

          expect(statusCode).toEqual(HTTP_STATUS.OK)
          expect(headers['x-request-id']).toEqual(traceId)
          expect(result).toEqual({ data: null, validation: { warnings: [] } })
          const stored = await readReceipt(server, goodDeliveryId)
          expect(stored.receipt.revision).toBe(1)
          expect(stored.body).toEqual(payload)
          return stored
        })
      },

      // Expects the Receipt not to be updated, with these errors
      expectNotUpdated: async ({ server, updateReceipt }, use) => {
        await use(async (payload, errors, options) => {
          const before = await readReceipt(server, goodDeliveryId)

          const { statusCode, result } = await updateReceipt(payload, options)

          expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
          expect(result.errors).toEqual(errors)
          expect(await readReceipt(server, goodDeliveryId)).toEqual(before)
        })
      },

      // Expects the Receipt not to be updated, with a 404 with this detail
      expectNotFound: async ({ server, updateReceipt }, use) => {
        await use(async (detail, deliveryId = goodDeliveryId) => {
          const updateSpy = vi.spyOn(receiptService, 'updateReceiptRecord')

          const { statusCode, result } = await updateReceipt(kind.corrected, {
            deliveryId
          })

          expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
          expect(result).toEqual({
            type: `${expectedTypeBase}not-found`,
            title: 'Not Found',
            detail,
            instance: kind.url(deliveryId),
            requestId: traceId
          })
          expect(updateSpy).toHaveBeenCalledTimes(0)
          expect(
            await version.requests.findRequestRecord(server.db, traceId)
          ).toBeNull()
        })
      }
    })
    test.beforeEach(clearStored)
    test.afterEach(clearStored)

    describe('Feature: Reporting an update to a Receipt', () => {
      describe('Scenario: A Receipt is updated', () => {
        test('updates the Receipt with valid details, recording who updated it and why', async ({
          server,
          storedReceipt,
          expectUpdated
        }) => {
          const { receipt, history } = await expectUpdated(kind.corrected, {
            headers: {
              ...organisationHeaders,
              ...clientHeaders,
              'x-dwt-client-id': 'updating-client',
              'x-dwt-client-name': encodeURIComponent('Updating Systems Ltd')
            }
          })

          expect(receipt).toEqual({
            ...storedReceipt.receipt,
            revision: 1,
            updatedAt: expect.any(Date)
          })
          expect(history).toEqual([
            storedReceipt.history[0],
            expect.objectContaining({
              revision: 1,
              action: 'updated',
              requestId: traceId,
              reason,
              createdAt: receipt.updatedAt
            })
          ])
          expect(
            await version.requests.findRequestRecord(server.db, traceId)
          ).toMatchObject({
            orgId: storedReceipt.receipt.orgId,
            clientId: 'updating-client',
            clientName: 'Updating Systems Ltd',
            method: 'PUT',
            path: kind.path,
            params: { deliveryId: goodDeliveryId },
            payloadHash: hashPayload(kind.corrected)
          })
        })
      })

      describe("Scenario: A Receipt isn't updated when a detail is invalid", () => {
        test('rejects the update, reporting each invalid field', async ({
          storedReceipt,
          expectNotUpdated
        }) => {
          const { carrier: _, ...withoutCarrier } = kind.corrected

          await expectNotUpdated(
            { ...withoutCarrier, receiptDateTime: 'not-a-date' },
            [
              expect.objectContaining({
                errorType: 'NotProvided',
                pointer: '/carrier'
              }),
              expect.objectContaining({ pointer: '/receiptDateTime' })
            ]
          )
        })

        test('rejects an invalid detail before looking up the Receipt', async ({
          updateReceipt
        }) => {
          const findReceiptRecordSpy = vi.spyOn(
            receiptService,
            'findReceiptRecord'
          )

          const { statusCode } = await updateReceipt({
            ...kind.corrected,
            apiCode: 'not allowed'
          })

          expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
          expect(findReceiptRecordSpy).toHaveBeenCalledTimes(0)
        })
      })

      describe("Scenario: A Receipt isn't updated without a valid x-reason", () => {
        test('rejects valid details when x-reason is not provided, saying it is required', async ({
          storedReceipt,
          expectNotUpdated
        }) => {
          await expectNotUpdated(
            kind.corrected,
            [
              {
                errorType: 'NotProvided',
                message: "'x-reason' is required",
                pointer: '/x-reason'
              }
            ],
            { reason: null }
          )
        })

        test.for([
          ['not a Display String', 'Receipt time corrected', 'InvalidFormat'],
          ['blank', '%"   "', 'InvalidValue'],
          ['too long', `%"${'a'.repeat(281)}"`, 'OutOfRange']
        ])(
          'rejects an x-reason that is %s',
          async (
            [, sentReason, errorType],
            { storedReceipt, expectNotUpdated }
          ) => {
            await expectNotUpdated(
              kind.corrected,
              [expect.objectContaining({ errorType, pointer: '/x-reason' })],
              { reason: sentReason }
            )
          }
        )
      })

      describe("Scenario: A Receipt isn't updated when it is not recognised", () => {
        test('rejects an update for a Delivery ID that has not been issued', async ({
          expectNotFound
        }) => {
          await expectNotFound(
            `Delivery ID not recognised: ${unissuedDeliveryId}`,
            unissuedDeliveryId
          )
        })

        test("rejects an update to another organisation's Receipt, as for an ID never issued", async ({
          server,
          expectNotFound
        }) => {
          await kind.store(server, goodDeliveryId, {
            orgId: otherOrganisationId
          })

          await expectNotFound(`Delivery ID not recognised: ${goodDeliveryId}`)

          expect(
            (await readReceipt(server, goodDeliveryId)).receipt.revision
          ).toBe(0)
        })

        test('rejects an update to the other kind of Receipt, as for an ID never issued', async ({
          server,
          expectNotFound
        }) => {
          const otherKind = receiptKinds.find(
            ({ undocumented }) => undocumented !== kind.undocumented
          )
          await otherKind.store(server, goodDeliveryId)

          await expectNotFound(`Delivery ID not recognised: ${goodDeliveryId}`)
        })
      })

      describe("Scenario: A cancelled Receipt isn't updated", () => {
        test('returns a 404, saying no Receipt has been recorded, storing nothing', async ({
          server,
          expectNotFound
        }) => {
          await kind.store(server, goodDeliveryId)
          await storeReceiptCancellation(server, goodDeliveryId, kind)

          await expectNotFound(
            `No Receipt has been recorded for Delivery ${goodDeliveryId}`
          )

          expect(
            await receiptService.findReceiptRecord(server.db, goodDeliveryId)
          ).toBeNull()
        })
      })
    })

    test('changes nothing, keeping its revision, when the same data is sent again', async ({
      server,
      storedReceipt,
      updateReceipt
    }) => {
      // The same request with its keys in another order, as a retry might be
      const reordered = Object.fromEntries(
        Object.entries(kind.payload).reverse()
      )

      const { statusCode, result } = await updateReceipt(reordered)

      expect(statusCode).toEqual(HTTP_STATUS.OK)
      expect(result).toEqual({ data: null, validation: { warnings: [] } })
      expect(await readReceipt(server, goodDeliveryId)).toEqual(storedReceipt)
      expect(
        await version.requests.findRequestRecord(server.db, traceId)
      ).toBeNull()
    })

    test('returns a 409, storing nothing, when another request changed the Receipt at the same time', async ({
      server,
      storedReceipt,
      updateReceipt
    }) => {
      vi.spyOn(receiptService, 'updateReceiptRecord').mockRejectedValue(
        new ConcurrentChangeError()
      )

      const { statusCode, result } = await updateReceipt(kind.corrected)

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
      storedReceipt,
      updateReceipt
    }) => {
      vi.spyOn(receiptService, 'updateReceiptRecord').mockRejectedValue(
        new Error('Database connection failed')
      )

      const { statusCode } = await updateReceipt(kind.corrected)

      expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    })

    test('is a 500, changing nothing, when no software provider was forwarded', async ({
      server,
      storedReceipt,
      updateReceipt
    }) => {
      const { statusCode } = await updateReceipt(kind.corrected, {
        headers: organisationHeaders
      })

      expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
      expect(await readReceipt(server, goodDeliveryId)).toEqual(storedReceipt)
    })

    test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
      storedReceipt,
      updateReceipt
    }) => {
      const { statusCode, result } = await updateReceipt(kind.corrected, {
        headers: {}
      })

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.detail).toEqual('the API Code supplied is invalid')
    })

    test('returns a 500 when the response body does not match the response schema', async ({
      server,
      storedReceipt,
      updateReceipt
    }) => {
      breakNextResponse(server, (body) => ({ ...body, data: 'not-null' }))

      const { statusCode } = await updateReceipt(kind.corrected)

      expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    })

    test('should return 401 when request is unauthenticated', async ({
      server
    }) => {
      const { statusCode } = await server.inject({
        method: 'PUT',
        url: kind.url(goodDeliveryId),
        payload: kind.corrected,
        headers: { ...forwardedHeaders, 'x-reason': xReason }
      })

      expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
    })

    test('stores the body as sent', async ({
      server,
      storedReceipt,
      expectUpdated
    }) => {
      await expectUpdated(kind.corrected)

      const { payload } = await version.requests.findRequestRecord(
        server.db,
        traceId
      )
      expect(fromPayload(payload)).toEqual(kind.corrected)
    })
  })

  // Only a Receipt recorded against a Delivery has one without it
  describe("Scenario: A Receipt isn't updated when none has been recorded for their Delivery", () => {
    const test = routeTest.extend({})
    test.beforeEach(clearStored)
    test.afterEach(clearStored)

    test('returns a 404, saying no Receipt has been recorded', async ({
      server
    }) => {
      await storeDelivery(server, goodDeliveryId, ['25HRA0B2'])

      const { statusCode, result } = await server.inject({
        method: 'PUT',
        url: receiptKinds[0].url(goodDeliveryId),
        payload: receiptKinds[0].corrected,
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
