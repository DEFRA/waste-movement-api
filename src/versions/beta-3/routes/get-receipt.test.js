import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import { forwardedHeaders } from '#test/data/organisation-headers.js'
import {
  receiptKinds,
  storeDelivery,
  storeReceiptCancellation,
  storeReceiptUpdate
} from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version

const receiptService = version.receipts

const traceId = 'get-receipt-trace-id-123'
const goodDeliveryId = '25KMT4Z9'
const unissuedDeliveryId = '25KMT9Z9'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

describe(`get receipt Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds what they store
  const clearStored = ({ server }) =>
    Promise.all(
      ['deliveries', 'receipts', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )

  describe.each(receiptKinds)('for $name', (kind) => {
    const test = routeTest.extend({
      // Requests the Receipt. Background: they are authenticated and have a
      // valid API Code.
      getReceipt: async ({ server }, use) => {
        await use((deliveryId = goodDeliveryId, headers = forwardedHeaders) =>
          server.inject({
            method: 'GET',
            url: kind.url(deliveryId),
            headers: {
              'x-cdp-request-id': traceId,
              Authorization: `Basic ${requestBasicAuthTest1}`,
              ...headers
            }
          })
        )
      },

      // Expects a 404 with this detail
      expectNotFound: async ({ getReceipt }, use) => {
        await use(async (detail, deliveryId = goodDeliveryId) => {
          const { statusCode, result } = await getReceipt(deliveryId)

          expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
          expect(result).toEqual({
            type: `${expectedTypeBase}not-found`,
            title: 'Not Found',
            detail,
            instance: kind.url(deliveryId),
            requestId: traceId
          })
        })
      }
    })
    test.beforeEach(clearStored)
    test.afterEach(clearStored)

    describe('Feature: Retrieving a Receipt', () => {
      describe('Scenario: Receipt details are successfully returned', () => {
        test('returns the Receipt with all the details they submitted', async ({
          server,
          getReceipt
        }) => {
          const stored = await kind.store(server, goodDeliveryId)

          const { statusCode, result, headers } = await getReceipt()

          expect(statusCode).toEqual(HTTP_STATUS.OK)
          expect(headers['x-request-id']).toEqual(traceId)
          expect(result).toEqual({
            data: kind.payload,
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
          getReceipt
        }) => {
          await kind.store(server, goodDeliveryId)
          const { createdAt, updatedAt } = await storeReceiptUpdate(
            server,
            goodDeliveryId,
            kind.corrected,
            kind
          )

          const { statusCode, result } = await getReceipt()

          expect(statusCode).toEqual(HTTP_STATUS.OK)
          expect(result).toEqual({
            data: kind.corrected,
            meta: {
              revision: 2,
              createdAt: createdAt.toISOString(),
              updatedAt: updatedAt.toISOString()
            }
          })
        })
      })

      describe("Scenario: A cancelled Receipt isn't returned", () => {
        test('returns a 404, saying no Receipt has been recorded', async ({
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

      describe("Scenario: A Receipt isn't returned when they aren't permitted to see it", () => {
        test("returns another organisation's Receipt as not recognised, in the same way as an ID never issued", async ({
          server,
          getReceipt,
          expectNotFound
        }) => {
          await kind.store(server, goodDeliveryId, {
            orgId: otherOrganisationId
          })

          await expectNotFound(`Delivery ID not recognised: ${goodDeliveryId}`)

          const unissued = await getReceipt(unissuedDeliveryId)
          const othersOrg = await getReceipt()
          expect(othersOrg.result).toEqual({
            ...unissued.result,
            detail: unissued.result.detail.replace(
              unissuedDeliveryId,
              goodDeliveryId
            ),
            instance: unissued.result.instance.replace(
              unissuedDeliveryId,
              goodDeliveryId
            )
          })
        })
      })

      describe("Scenario: A Receipt isn't returned when it is not recognised", () => {
        test('returns a 404, saying the Delivery ID is not recognised', async ({
          expectNotFound
        }) => {
          await expectNotFound(
            `Delivery ID not recognised: ${unissuedDeliveryId}`,
            unissuedDeliveryId
          )
        })

        test('returns the other kind of Receipt as not recognised', async ({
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
    })

    test('returns a 400 when the deliveryId is not in the ID format', async ({
      getReceipt
    }) => {
      const { statusCode, result } = await getReceipt('NONEXISTENT')

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual([
        expect.objectContaining({ pointer: '/deliveryId' })
      ])
    })

    test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
      getReceipt
    }) => {
      const findReceiptRecordSpy = vi.spyOn(receiptService, 'findReceiptRecord')

      const { statusCode, result } = await getReceipt(goodDeliveryId, {})

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.detail).toEqual('the API Code supplied is invalid')
      expect(findReceiptRecordSpy).toHaveBeenCalledTimes(0)
    })

    test('returns a 500 when looking up the Receipt fails', async ({
      server,
      getReceipt
    }) => {
      await kind.store(server, goodDeliveryId)
      vi.spyOn(receiptService, 'findReceiptRecord').mockRejectedValue(
        new Error('Database connection failed')
      )

      const { statusCode } = await getReceipt()

      expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    })

    test('returns a 500 when the request that left it as it is is missing', async ({
      server,
      getReceipt
    }) => {
      await kind.store(server, goodDeliveryId)
      await server.db.collection(collectionName('requests')).deleteMany({})

      const { statusCode } = await getReceipt()

      expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    })

    test('returns a 500 when the response body does not match the response schema', async ({
      server,
      getReceipt
    }) => {
      await kind.store(server, goodDeliveryId)
      breakNextResponse(server, (body) => ({ ...body, meta: undefined }))

      const { statusCode } = await getReceipt()

      expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    })

    test('should return 401 when request is unauthenticated', async ({
      server
    }) => {
      const { statusCode } = await server.inject({
        method: 'GET',
        url: kind.url(goodDeliveryId),
        headers: forwardedHeaders
      })

      expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
    })
  })

  // Only a Receipt recorded against a Delivery has one without it
  describe("Scenario: A Receipt isn't returned before it is recorded", () => {
    const test = routeTest.extend({})
    test.beforeEach(clearStored)
    test.afterEach(clearStored)

    test('returns a 404, saying no Receipt has been recorded for their Delivery', async ({
      server
    }) => {
      await storeDelivery(server, goodDeliveryId, ['25HRA0B2'])

      const { statusCode, result } = await server.inject({
        method: 'GET',
        url: receiptKinds[0].url(goodDeliveryId),
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...forwardedHeaders
        }
      })

      expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      expect(result.detail).toEqual(
        `No Receipt has been recorded for Delivery ${goodDeliveryId}`
      )
    })

    test("returns a Receipt for another organisation's Delivery, with none recorded, as not recognised", async ({
      server
    }) => {
      await storeDelivery(server, goodDeliveryId, ['25HRA0B2'], {
        orgId: otherOrganisationId
      })

      const { statusCode, result } = await server.inject({
        method: 'GET',
        url: receiptKinds[0].url(goodDeliveryId),
        headers: {
          'x-cdp-request-id': traceId,
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...forwardedHeaders
        }
      })

      expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      expect(result.detail).toEqual(
        `Delivery ID not recognised: ${goodDeliveryId}`
      )
    })
  })
})
