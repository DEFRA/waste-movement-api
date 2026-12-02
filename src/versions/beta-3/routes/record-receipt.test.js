import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { apiCode1 } from '#test/data/api-codes.js'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { breakNextResponse } from '#test/helpers/break-next-response.js'
import {
  forwardedClient,
  forwardedOrganisationId,
  forwardedHeaders
} from '#test/data/organisation-headers.js'
import { fromPayload, hashPayload } from '#/common/data/payload.js'
import {
  receiptDateTime,
  brokerOrDealerEntry,
  supportingReference,
  carrier,
  receiver,
  physicalDetails,
  treatment,
  wasteItem
} from '../schemas/test-helpers.js'
import { storeDelivery } from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

const { apiVersion } = version
import { createLogger } from '#/common/helpers/logging/logger.js'

const delivery = version.deliveries

const backoffOptionsConfig = vi.hoisted(() => ({
  numOfAttempts: 3,
  startingDelay: 1
}))
const treatments = [treatment]

vi.mock('@defra/waste-movement-utils', async () => {
  const originalModule = await vi.importActual('@defra/waste-movement-utils')

  return {
    ...originalModule,
    backoffOptions: () => backoffOptionsConfig
  }
})

vi.mock('#/common/http/waste-tracking.js', () => ({
  createMovementId: vi.fn().mockResolvedValue('25KMT4Z9'),
  createDeliveryId: vi.fn().mockResolvedValue('25KMT4Z9')
}))

const deliveryId = '25KMT4Z9'
const url = `/${apiVersion}/deliveries/${deliveryId}/receipt`
const traceId = 'trace-id-123'
const secondTraceId = 'trace-id-456'
const authHeaders = { Authorization: `Basic ${requestBasicAuthTest1}` }
const tracedHeaders = { 'x-cdp-request-id': traceId }
const tracedAuthHeaders = {
  ...authHeaders,
  ...tracedHeaders,
  ...forwardedHeaders
}

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const test = routeTest.extend({
  // Submits a receipt against the delivery
  submit: async ({ server }, use) => {
    await use((payload) =>
      server.inject({
        method: 'POST',
        url,
        payload,
        headers: tracedAuthHeaders
      })
    )
  },

  // Records the delivery, then expects a receipt against it to be accepted
  expectCreated: async ({ server, submit }, use) => {
    await use(async (payload) => {
      await storeDelivery(server, deliveryId)

      const { statusCode, result } = await submit(payload)

      expect(statusCode).toEqual(HTTP_STATUS.CREATED)
      expect(result.data).toEqual({ deliveryId })
    })
  },

  // Records the delivery, then expects a receipt against it to be rejected
  expectRejected: async ({ server, submit }, use) => {
    await use(async (payload, errors) => {
      await storeDelivery(server, deliveryId)

      const { statusCode, result } = await submit(payload)

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(errors)
    })
  }
})

describe(`POST /${apiVersion}/deliveries/{deliveryId}/receipt`, () => {
  test.beforeEach(async ({ server }) => {
    await server.db.collection(collectionName('deliveries')).deleteMany({})
    await server.db.collection(collectionName('receipts')).deleteMany({})

    await server.db.collection(collectionName('requests')).deleteMany({})
  })

  test('acknowledges receipt against an existing delivery and returns 201 with the envelope shape', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)

    const { statusCode, result, headers } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result).toEqual({
      data: { deliveryId },
      validation: { warnings: [] }
    })
    expect(headers['x-request-id']).toBeDefined()
  })

  test('stores the request as sent against its delivery', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)
    const payload = {
      receiptDateTime,
      carrier,
      receiver,
      physicalDetails,
      treatments
    }

    const { statusCode } = await server.inject({
      method: 'POST',
      url,
      payload,
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    const recordInDb = await server.db
      .collection(collectionName('receipts'))
      .findOne({ deliveryId })

    expect(recordInDb).toMatchObject({
      orgId: forwardedOrganisationId,
      revision: 0
    })
    expect(recordInDb).not.toHaveProperty('payload')

    const requestInDb = await version.requests.findRequestRecord(
      server.db,
      traceId
    )
    expect(requestInDb).toMatchObject({
      orgId: forwardedOrganisationId,
      ...forwardedClient,
      payloadHash: hashPayload(payload)
    })
    expect(fromPayload(requestInDb.payload)).toEqual(payload)
    expect(recordInDb.requestId).toEqual(requestInDb.requestId)
  })

  test('returns a 409, keeping the first receipt, when the delivery has already been received', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)
    const payload = {
      receiptDateTime,
      carrier,
      receiver,
      physicalDetails,
      treatments
    }
    const submit = (body, requestId = traceId) =>
      server.inject({
        method: 'POST',
        url,
        payload: body,
        headers: { ...tracedAuthHeaders, 'x-cdp-request-id': requestId }
      })

    expect((await submit(payload)).statusCode).toEqual(HTTP_STATUS.CREATED)
    const { statusCode, result } = await submit(
      { ...payload, treatments: [...treatments, ...treatments] },
      secondTraceId
    )

    expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
    expect(result).toEqual({
      type: `${expectedTypeBase}conflict`,
      title: 'Conflict',
      detail: `A receipt has already been recorded for delivery ID: ${deliveryId}`,
      instance: url,
      requestId: secondTraceId
    })
    const receipts = await server.db
      .collection(collectionName('receipts'))
      .find({ deliveryId })
      .toArray()
    const [receipt] = receipts
    expect(receipts).toHaveLength(1)
    expect(receipt.requestId).toEqual(traceId)
    // The rejected request isn't kept
    expect(
      await version.requests.findRequestRecord(server.db, secondTraceId)
    ).toBeNull()
  })

  test('returns 201 again, storing nothing more, when the same receipt is resubmitted', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)
    const submit = (payload, requestId = traceId) =>
      server.inject({
        method: 'POST',
        url,
        payload,
        headers: { ...tracedAuthHeaders, 'x-cdp-request-id': requestId }
      })

    await submit({
      receiptDateTime,
      carrier,
      receiver,
      physicalDetails,
      treatments
    })
    // The same request with its keys in another order, as a retry might be
    const { statusCode, result } = await submit(
      { treatments, physicalDetails, receiver, carrier, receiptDateTime },
      secondTraceId
    )

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result).toEqual({
      data: { deliveryId },
      validation: { warnings: [] }
    })
    expect(
      await server.db
        .collection(collectionName('receipts'))
        .countDocuments({ deliveryId })
    ).toBe(1)
    expect(
      await version.requests.findRequestRecord(server.db, secondTraceId)
    ).toBeNull()
  })

  test('returns a 409 for the delivery an undocumented receipt created', async ({
    server
  }) => {
    const undocumented = await server.inject({
      method: 'POST',
      url: `/${apiVersion}/receipts`,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId: 'No delivery was recorded',
        carrier,
        receiver,
        wasteItems: [{ ...wasteItem, treatments }]
      },
      headers: tracedAuthHeaders
    })
    expect(undocumented.statusCode).toEqual(HTTP_STATUS.CREATED)

    const { statusCode } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: { ...tracedAuthHeaders, 'x-cdp-request-id': secondTraceId }
    })

    expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
  })

  test('returns a 500 when persisting the receipt fails for another reason', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)
    vi.spyOn(version.receipts, 'createReceiptRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('stores nothing when the delivery does not exist', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(
      await server.db.collection(collectionName('receipts')).countDocuments()
    ).toBe(0)
  })

  // Scenario: A Receipt is created when more than one treatment is declared.
  test('acknowledges receipt when more than one treatment is declared', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)

    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments: [treatment, { ...treatment, disposalOrRecoveryCode: 'D10' }]
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result).toEqual({
      data: { deliveryId },
      validation: { warnings: [] }
    })
  })

  test('acknowledges receipt when a brokerOrDealer and supportingReferences are provided', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)

    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments,
        brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] },
        supportingReferences: [supportingReference]
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result).toEqual({
      data: { deliveryId },
      validation: { warnings: [] }
    })
  })

  test('returns a 400 when a declared brokerOrDealer has no details', async ({
    server
  }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments,
        brokerOrDealer: { isPresent: true }
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        pointer: '/brokerOrDealer/items'
      })
    )
  })

  test('returns a 400 when a supportingReference has an unrecognised label', async ({
    server
  }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments,
        supportingReferences: [{ ...supportingReference, label: 'Not A Label' }]
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        errorType: 'InvalidValue',
        pointer: '/supportingReferences/0/label'
      })
    )
  })

  test('echoes the inbound x-cdp-request-id as x-request-id', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)

    const { headers } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: {
        ...authHeaders,
        ...forwardedHeaders,
        'x-cdp-request-id': 'trace-id-123'
      }
    })

    expect(headers['x-request-id']).toEqual(traceId)
  })

  test('returns a 404 when the delivery does not exist', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
    expect(result).toEqual({
      detail: `No delivery exists with delivery ID: ${deliveryId}`,
      instance: `/${apiVersion}/deliveries/25KMT4Z9/receipt`,
      title: 'Not Found',
      type: `${expectedTypeBase}not-found`,
      requestId: traceId
    })
  })

  test('returns a 400 when the deliveryId is not in the ID format', async ({
    server
  }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url: `/${apiVersion}/deliveries/NONEXISTENT/receipt`,
      payload: {},
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      {
        errorType: 'InvalidFormat',
        message: "must match pattern '^[0-9]{2}[A-Z0-9]{6,7}$'",
        pointer: '/deliveryId'
      }
    ])
  })

  // apiCode is sent in the x-api-code header and resolved by the
  // external API, so the backend rejects it in the body.
  test('returns a 400 when apiCode is sent in the body', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        apiCode: apiCode1,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: '1 validation error occurred',
      errors: [
        {
          errorType: 'NotAllowed',
          message: 'must NOT have additional properties',
          pointer: '/apiCode'
        }
      ],
      instance: `/${apiVersion}/deliveries/25KMT4Z9/receipt`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 400 when carrier is missing', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: '1 validation error occurred',
      errors: [
        {
          errorType: 'NotProvided',
          message: "'carrier' is required",
          pointer: '/carrier'
        }
      ],
      instance: `/${apiVersion}/deliveries/25KMT4Z9/receipt`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 400 when physicalDetails is missing', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: { receiptDateTime, carrier, receiver, treatments },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: '1 validation error occurred',
      errors: [
        {
          errorType: 'NotProvided',
          message: "'physicalDetails' is required",
          pointer: '/physicalDetails'
        }
      ],
      instance: `/${apiVersion}/deliveries/25KMT4Z9/receipt`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  // Scenario: A Receipt isn't created when no treatment is declared.
  test('returns a 400 when treatments is missing', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: '1 validation error occurred',
      errors: [
        {
          errorType: 'NotProvided',
          message: "'treatments' is required",
          pointer: '/treatments'
        }
      ],
      instance: `/${apiVersion}/deliveries/25KMT4Z9/receipt`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  // Scenario: A Receipt isn't created when any one of several treatments is
  // declared with missing or invalid details.
  test('returns a 400 naming each invalid field of each invalid treatment', async ({
    server
  }) => {
    const { weight, ...noWeight } = treatment
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments: [
          treatment,
          noWeight,
          { ...treatment, disposalOrRecoveryCode: 'R14' }
        ]
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.errors).toEqual([
      expect.objectContaining({
        errorType: 'NotProvided',
        pointer: '/treatments/1/weight'
      }),
      expect.objectContaining({
        errorType: 'InvalidValue',
        pointer: '/treatments/2/disposalOrRecoveryCode'
      })
    ])
  })

  test('returns a 400 when receiver is missing', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: '1 validation error occurred',
      errors: [
        {
          errorType: 'NotProvided',
          message: "'receiver' is required",
          pointer: '/receiver'
        }
      ],
      instance: `/${apiVersion}/deliveries/25KMT4Z9/receipt`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 400 when no organisation was forwarded (unknown or disabled API code)', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)

    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: { ...authHeaders, ...tracedHeaders }
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: 'the API Code supplied is invalid',
      instance: `/${apiVersion}/deliveries/25KMT4Z9/receipt`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 500 when the delivery lookup fails', async ({ server }) => {
    const error = 'Database connection failed'
    vi.spyOn(delivery, 'findDeliveryMovementIds').mockRejectedValue(
      new Error(error)
    )

    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    expect(result).toEqual({
      instance: `/${apiVersion}/deliveries/25KMT4Z9/receipt`,
      title: 'Internal Server Error',
      type: `${expectedTypeBase}internal-server-error`,
      requestId: traceId
    })
  })

  test('returns 401 when unauthenticated', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
    expect(result).toEqual({
      detail: 'Missing authentication',
      instance: url,
      title: 'Unauthorized',
      type: `${expectedTypeBase}unauthorized`,
      requestId: traceId
    })
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId)
    breakNextResponse(server, (body) => ({ ...body, data: {} }))

    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        carrier,
        receiver,
        physicalDetails,
        treatments
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    expect(result).toEqual({
      instance: url,
      title: 'Internal Server Error',
      type: `${expectedTypeBase}internal-server-error`,
      requestId: traceId
    })
  })

  describe('Feature: Recording when the waste was actually received', () => {
    const withReceiptDateTime = (value = receiptDateTime) => ({
      receiptDateTime: value,
      carrier,
      receiver,
      physicalDetails,
      treatments
    })

    describe('Scenario: A receipt is recorded when a valid date and time of receipt is declared for a known delivery', () => {
      test.for([
        ['2026-10-14T09:30:00Z'],
        ['2026-10-14T10:30:00+01:00'],
        // A moment ago: anything not later than the time of submission.
        [new Date(Date.now() - 1000).toISOString()]
      ])(
        'records the receipt received at %p',
        async ([value], { expectCreated }) => {
          await expectCreated(withReceiptDateTime(value))
        }
      )
    })

    describe("Scenario Outline: A receipt isn't recorded when the date and time of receipt is missing or invalid", () => {
      const pointer = '/receiptDateTime'

      test('rejects a date and time of receipt that is not provided, as required', async ({
        expectRejected
      }) => {
        const { receiptDateTime: _, ...payload } = withReceiptDateTime()
        await expectRejected(payload, [
          {
            errorType: 'NotProvided',
            message: "'receiptDateTime' is required",
            pointer
          }
        ])
      })

      test('rejects a date and time of receipt of "", as required', async ({
        expectRejected
      }) => {
        await expectRejected(withReceiptDateTime(''), [
          {
            errorType: 'NotProvided',
            message: "'receiptDateTime' is required",
            pointer
          }
        ])
      })

      test.for(['14/10/2026', '2026-13-01T10:00:00Z', 'Yesterday'])(
        'rejects a date and time of receipt of %p as not a valid date and time',
        async (value, { expectRejected }) => {
          await expectRejected(withReceiptDateTime(value), [
            {
              errorType: 'InvalidFormat',
              message: "must match format 'date-time'",
              pointer
            }
          ])
        }
      )

      test('rejects a date and time of receipt in the future', async ({
        expectRejected
      }) => {
        await expectRejected(withReceiptDateTime('2099-01-01T09:00:00Z'), [
          {
            errorType: 'OutOfRange',
            message: 'must not be in the future',
            pointer
          }
        ])
      })
    })
  })

  test('logs a rejected receipt against the Movements delivered under it', async ({
    server
  }) => {
    await storeDelivery(server, deliveryId, ['25HRA0B1', '25HRA0B2'])
    const info = vi.spyOn(createLogger(), 'info')

    const { statusCode } = await server.inject({
      method: 'POST',
      url,
      payload: {},
      headers: tracedAuthHeaders
    })

    const journeyLines = info.mock.calls
      .map(([fields]) => fields)
      .filter((fields) => fields?.event?.action === 'receipt-recorded')

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(
      journeyLines.map((fields) => [
        fields['transaction.id'],
        fields['span.id']
      ])
    ).toEqual([
      ['25HRA0B1', deliveryId],
      ['25HRA0B2', deliveryId]
    ])
  })
})
