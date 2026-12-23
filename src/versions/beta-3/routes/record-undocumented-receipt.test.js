import Boom from '@hapi/boom'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { apiCode1 } from '#test/data/api-codes.js'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import {
  forwardedClient,
  forwardedOrganisationId,
  forwardedHeaders
} from '#test/data/organisation-headers.js'
import {
  receiptDateTime,
  brokerOrDealerEntry,
  supportingReference,
  carrier,
  consignmentNote,
  hazardous,
  hazardousComponent,
  hazardousPresent,
  hazardousWasteItem,
  pops,
  popComponent,
  popsPresent,
  receiver,
  treatment,
  wasteItem
} from '../schemas/test-helpers.js'
import { fromPayload } from '#/common/data/payload.js'
import { createUndocumentedReceiptId } from '#/common/http/waste-tracking.js'
import { collectionName, version } from '../index.js'
import { createdMeta } from '../data/test-helpers.js'

const { apiVersion } = version

// A receipt needs at least one treatment on every waste item.
const wasteItems = [{ ...wasteItem, treatments: [treatment] }]
const reasonForNoDeliveryId =
  'No delivery was recorded prior to receipt; waste received directly from the producer.'

vi.mock('#/common/http/waste-tracking.js', () => ({
  createUndocumentedReceiptId: vi.fn().mockResolvedValue('25RCP7Q4')
}))

const url = `/${apiVersion}/receipts`
const traceId = 'trace-id-123'
const authHeaders = { Authorization: `Basic ${requestBasicAuthTest1}` }
const tracedHeaders = { 'x-cdp-request-id': traceId }
const tracedAuthHeaders = {
  ...authHeaders,
  ...tracedHeaders,
  ...forwardedHeaders
}

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

// The ID minted for the undocumented Receipt
const undocumentedReceiptId = '25RCP7Q4'

const test = routeTest.extend({
  // Submits an undocumented receipt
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

  // How many receipts are stored
  storedReceipts: async ({ server }, use) => {
    await use(() =>
      server.db
        .collection(collectionName('undocumented-receipts'))
        .countDocuments()
    )
  },

  // Expects the receipt to be accepted and stored
  expectCreated: async ({ submit, storedReceipts }, use) => {
    await use(async (payload) => {
      const { statusCode, result } = await submit(payload)

      expect(statusCode).toEqual(HTTP_STATUS.CREATED)
      expect(result.data).toEqual({ undocumentedReceiptId })
      expect(await storedReceipts()).toBe(1)
    })
  },

  // Expects the receipt to be rejected, with nothing stored
  expectRejected: async ({ submit, storedReceipts }, use) => {
    await use(async (payload, errors) => {
      const { statusCode, result } = await submit(payload)

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(errors)
      expect(await storedReceipts()).toBe(0)
    })
  }
})

// The entries a request wrote to the history, as what and which document
const historyOf = async (db, requestId) =>
  (await version.history.findRequestHistory(db, requestId)).map(
    ({ entityType, entityId, action }) => ({ entityType, entityId, action })
  )

describe(`POST /${apiVersion}/receipts`, () => {
  test.beforeEach(async ({ server }) => {
    await server.db.collection(collectionName('deliveries')).deleteMany({})
    await server.db.collection(collectionName('receipts')).deleteMany({})
    await server.db
      .collection(collectionName('undocumented-receipts'))
      .deleteMany({})

    await server.db.collection(collectionName('requests')).deleteMany({})
    await server.db.collection(collectionName('history')).deleteMany({})
  })

  test('records the undocumented Receipt under a new ID of its own, with no Delivery, and returns 201 with the envelope shape', async ({
    server
  }) => {
    const payload = {
      receiptDateTime,
      reasonForNoDeliveryId,
      carrier,
      receiver,
      wasteItems
    }

    const { statusCode, result, headers } = await server.inject({
      method: 'POST',
      url,
      payload,
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result).toEqual({
      data: { undocumentedReceiptId },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expect(headers['x-request-id']).toBeDefined()

    // No Delivery, and nothing in the Receipts recorded against one
    expect(
      await server.db.collection(collectionName('deliveries')).countDocuments()
    ).toBe(0)
    expect(
      await server.db.collection(collectionName('receipts')).countDocuments()
    ).toBe(0)

    const stored =
      await version.undocumentedReceipts.findUndocumentedReceiptRecord(
        server.db,
        undocumentedReceiptId
      )
    expect(stored).toMatchObject({
      undocumentedReceiptId,
      orgId: forwardedOrganisationId,
      revision: 0
    })

    // The Receipt refers to the one request stored
    const requests = await server.db
      .collection(collectionName('requests'))
      .find({})
      .toArray()
    expect(requests).toEqual([
      expect.objectContaining({
        requestId: stored.requestId,
        orgId: forwardedOrganisationId,
        ...forwardedClient
      })
    ])
    const [storedRequest] = requests
    expect(fromPayload(storedRequest.payload)).toEqual(payload)
    expect(await historyOf(server.db, storedRequest.requestId)).toEqual([
      {
        entityType: 'undocumented-receipt',
        entityId: stored._id,
        action: 'created'
      }
    ])
  })

  test('stores neither the request nor the receipt when storing the receipt fails', async ({
    server,
    submit,
    storedReceipts
  }) => {
    vi.spyOn(
      version.undocumentedReceipts,
      'createUndocumentedReceiptRecord'
    ).mockRejectedValue(new Error('Database connection failed'))

    const { statusCode } = await submit({
      receiptDateTime,
      reasonForNoDeliveryId,
      carrier,
      receiver,
      wasteItems
    })

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    expect(await storedReceipts()).toBe(0)
    expect(
      await server.db.collection(collectionName('requests')).countDocuments()
    ).toBe(0)
  })

  test('logs its journey step against the undocumented receipt ID', async ({
    submit
  }) => {
    const info = vi.spyOn(createLogger(), 'info')

    await submit({
      receiptDateTime,
      reasonForNoDeliveryId,
      carrier,
      receiver,
      wasteItems
    })

    const journeyLines = info.mock.calls
      .map(([fields]) => fields)
      .filter(
        (fields) => fields?.event?.action === 'undocumented-receipt-recorded'
      )
    expect(journeyLines).toEqual([
      expect.objectContaining({
        event: { action: 'undocumented-receipt-recorded', outcome: 'success' },
        'span.id': undocumentedReceiptId
      })
    ])
    expect(journeyLines[0]).not.toHaveProperty('transaction.id')
  })

  // Scenario: A Receipt is created when more than one treatment is declared.
  test('acknowledges receipt when a waste item has more than one treatment', async ({
    server
  }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems: [
          {
            ...wasteItem,
            treatments: [
              treatment,
              { ...treatment, disposalOrRecoveryCode: 'D10' }
            ]
          }
        ]
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result).toEqual({
      data: { undocumentedReceiptId },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
  })

  test('acknowledges receipt when a brokerOrDealer and supportingReferences are provided', async ({
    server
  }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems,
        brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] },
        supportingReferences: [supportingReference]
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.CREATED)
    expect(result).toEqual({
      data: { undocumentedReceiptId },
      meta: createdMeta(),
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
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems,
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
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems,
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
    const { headers } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems
      },
      headers: tracedAuthHeaders
    })

    expect(headers['x-request-id']).toEqual(traceId)
  })

  test('returns a 400 when required fields are missing', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {},
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: '5 validation errors occurred',
      errors: [
        {
          errorType: 'NotProvided',
          message: "'reasonForNoDeliveryId' is required",
          pointer: '/reasonForNoDeliveryId'
        },
        {
          errorType: 'NotProvided',
          message: "'receiptDateTime' is required",
          pointer: '/receiptDateTime'
        },
        {
          errorType: 'NotProvided',
          message: "'carrier' is required",
          pointer: '/carrier'
        },
        {
          errorType: 'NotProvided',
          message: "'receiver' is required",
          pointer: '/receiver'
        },
        {
          errorType: 'NotProvided',
          message: "'wasteItems' is required",
          pointer: '/wasteItems'
        }
      ],
      instance: `/${apiVersion}/receipts`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 400 when carrier is missing', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: { receiptDateTime, reasonForNoDeliveryId, receiver, wasteItems },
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
      instance: `/${apiVersion}/receipts`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 400 when wasteItems is missing', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: { receiptDateTime, reasonForNoDeliveryId, carrier, receiver },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: '1 validation error occurred',
      errors: [
        {
          errorType: 'NotProvided',
          message: "'wasteItems' is required",
          pointer: '/wasteItems'
        }
      ],
      instance: `/${apiVersion}/receipts`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  // Scenario: A Receipt isn't created when no treatment is declared.
  test('returns a 400 when a waste item has no treatments', async ({
    server
  }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems: [wasteItem]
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
          pointer: '/wasteItems/0/treatments'
        }
      ],
      instance: `/${apiVersion}/receipts`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 400 when receiver is missing', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: { receiptDateTime, reasonForNoDeliveryId, carrier, wasteItems },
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
      instance: `/${apiVersion}/receipts`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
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
        wasteItems,
        reasonForNoDeliveryId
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
      instance: `/${apiVersion}/receipts`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 400 when no organisation was forwarded (unknown or disabled API code)', async ({
    server
  }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems
      },
      headers: { ...authHeaders, ...tracedHeaders }
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result).toEqual({
      detail: 'the API Code supplied is invalid',
      instance: `/${apiVersion}/receipts`,
      title: 'Bad Request',
      type: `${expectedTypeBase}bad-request`,
      requestId: traceId
    })
  })

  test('returns a 502, storing nothing, when no undocumented receipt ID can be minted', async ({
    server,
    storedReceipts
  }) => {
    vi.mocked(createUndocumentedReceiptId).mockRejectedValueOnce(
      Boom.badGateway('Failed to get a waste tracking ID')
    )

    const { statusCode } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems
      },
      headers: tracedAuthHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_GATEWAY)
    expect(await storedReceipts()).toBe(0)
    expect(
      await server.db.collection(collectionName('requests')).countDocuments()
    ).toBe(0)
  })

  test('returns 401 when unauthenticated', async ({ server }) => {
    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems
      },
      headers: tracedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
    expect(result).toEqual({
      detail: 'Missing authentication',
      instance: `/${apiVersion}/receipts`,
      title: 'Unauthorized',
      type: `${expectedTypeBase}unauthorized`,
      requestId: traceId
    })
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server
  }) => {
    vi.mocked(createUndocumentedReceiptId).mockResolvedValueOnce(42)
    // Stubbed so the bad id isn't rejected by the DB schemas first.
    vi.spyOn(
      version.undocumentedReceipts,
      'createUndocumentedReceiptRecord'
    ).mockResolvedValueOnce({})

    const { statusCode, result } = await server.inject({
      method: 'POST',
      url,
      payload: {
        receiptDateTime,
        reasonForNoDeliveryId: 'No delivery was recorded',
        carrier,
        receiver,
        wasteItems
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

  // Shared by the business scenario features below.
  // Background: they are authenticated and have a valid API Code.

  // A receipt needs at least one treatment on every waste item.
  const receiptItem = (item) => ({ ...item, treatments: [treatment] })
  const nonHazardousItem = receiptItem(wasteItem)
  const hazardousItem = receiptItem(hazardousWasteItem)

  const withWasteItems = (items, extra = {}) => ({
    receiptDateTime,
    reasonForNoDeliveryId,
    carrier,
    receiver,
    wasteItems: items,
    ...extra
  })

  const consignmentNoteRequired = {
    errorType: 'NotProvided',
    message:
      "Required when a waste item declares hazardous properties, with a 'code' or a 'reasonForNoCode'",
    pointer: '/consignmentNote'
  }

  describe('Feature: Describing the waste when recording the receipt of undocumented waste', () => {
    // Every classification declares its POPs and hazardous properties; these
    // scenarios aren't about them, so it's always none unless the test says
    // otherwise.
    const withClassification = (classification) =>
      withWasteItems([
        {
          ...nonHazardousItem,
          classification: { pops, hazardous, ...classification }
        }
      ])

    const reasonForNoCode = 'Carrier did not provide a consignment note'

    // A code that isn't six digits fails the schema; a six-digit code that
    // isn't in the reference data fails the check in
    // waste-reference-data-checks.js.
    const ewcCodeBadlyFormatted = (pointer) => ({
      errorType: 'InvalidFormat',
      message: "must match pattern '^\\d{6}$'",
      pointer
    })
    const ewcCodeNotRecognised = (pointer) => ({
      errorType: 'InvalidValue',
      message: 'must be a recognised EWC code',
      pointer
    })
    const reasonRequired = {
      errorType: 'NotProvided',
      message:
        "Required when a waste item declares hazardous properties and 'code' is not provided",
      pointer: '/consignmentNote/reasonForNoCode'
    }

    describe('Scenario: A Receipt is created when non-hazardous waste is described without a consignment code', () => {
      test('creates the receipt for a waste description and a non-hazardous EWC code', async ({
        expectCreated
      }) => {
        await expectCreated(
          withClassification({
            wasteDescription: 'Paper and cardboard',
            ewcCodes: ['200101']
          })
        )
      })
    })

    describe('Scenario: A Receipt is created when a consignment code is given for non-hazardous waste', () => {
      test('creates the receipt for a non-hazardous EWC code and a valid consignment code', async ({
        expectCreated
      }) => {
        await expectCreated(
          withWasteItems([nonHazardousItem], { consignmentNote })
        )
      })
    })

    describe('Scenario: A Receipt is created when a mirror EWC code is provided', () => {
      test.for([
        ['1 EWC code', ['170504']],
        ['2 EWC codes', ['170504', '191212']],
        ['5 EWC codes', ['170504', '191212', '170904', '170604', '200101']]
      ])(
        'creates the receipt with %s',
        async ([_, ewcCodes], { expectCreated }) => {
          await expectCreated(
            withClassification({
              wasteDescription: 'Soil and stones',
              ewcCodes
            })
          )
        }
      )
    })

    describe("Scenario Outline: A Receipt isn't created when the waste description is missing", () => {
      test('rejects a waste description that is not provided as required', async ({
        expectRejected
      }) => {
        await expectRejected(withClassification({ ewcCodes: ['200101'] }), [
          {
            errorType: 'NotProvided',
            message: "'wasteDescription' is required",
            pointer: '/wasteItems/0/classification/wasteDescription'
          }
        ])
      })

      test('rejects a waste description of ""', async ({ expectRejected }) => {
        await expectRejected(
          withClassification({ wasteDescription: '', ewcCodes: ['200101'] }),
          [
            {
              errorType: 'OutOfRange',
              message: 'must NOT have fewer than 1 characters',
              pointer: '/wasteItems/0/classification/wasteDescription'
            }
          ]
        )
      })
    })

    describe("Scenario Outline: A Receipt isn't created when the EWC code is missing or invalid", () => {
      const description = { wasteDescription: 'Paper and cardboard' }

      // Examples: Not provided or empty
      test('rejects EWC codes that are not provided as required', async ({
        expectRejected
      }) => {
        await expectRejected(withClassification(description), [
          {
            errorType: 'NotProvided',
            message: "'ewcCodes' is required",
            pointer: '/wasteItems/0/classification/ewcCodes'
          }
        ])
      })

      // "" isn't six digits, so it's reported as a format error.
      test('rejects an EWC code of ""', async ({ expectRejected }) => {
        await expectRejected(
          withClassification({ ...description, ewcCodes: [''] }),
          [ewcCodeBadlyFormatted('/wasteItems/0/classification/ewcCodes/0')]
        )
      })

      // Examples: Not recognised
      test.for(['2001', '200101*', '20 01 01'])(
        'rejects an EWC code of %p as not in the recognised format',
        async (code, { expectRejected }) => {
          await expectRejected(
            withClassification({ ...description, ewcCodes: [code] }),
            [ewcCodeBadlyFormatted('/wasteItems/0/classification/ewcCodes/0')]
          )
        }
      )

      test('rejects an EWC code of "999999" as not recognised', async ({
        expectRejected
      }) => {
        await expectRejected(
          withClassification({ ...description, ewcCodes: ['999999'] }),
          [ewcCodeNotRecognised('/wasteItems/0/classification/ewcCodes/0')]
        )
      })
    })

    describe("Scenario: A Receipt isn't created when more than 5 EWC codes are declared", () => {
      test('rejects 6 EWC codes, saying no more than 5 are permitted', async ({
        expectRejected
      }) => {
        await expectRejected(
          withClassification({
            wasteDescription: 'Soil and stones',
            ewcCodes: [
              '170504',
              '191212',
              '170904',
              '170604',
              '200101',
              '200301'
            ]
          }),
          [
            {
              errorType: 'OutOfRange',
              message: 'must NOT have more than 5 items',
              pointer: '/wasteItems/0/classification/ewcCodes'
            }
          ]
        )
      })
    })

    describe('Scenario Outline: A Receipt is created when hazardous waste has a consignment code', () => {
      test.for([
        ['EA / NRW', 'SMITHS/A1234'],
        ['SEPA', 'SA1234567'],
        ['NIEA', 'DA1234567']
      ])(
        'creates the receipt with a %s code of %s',
        async ([_, code], { expectCreated }) => {
          await expectCreated(
            withWasteItems([hazardousItem], { consignmentNote: { code } })
          )
        }
      )
    })

    describe('Scenario: A Receipt is created when hazardous waste has a reason for no consignment code', () => {
      test('creates the receipt with a hazardous EWC code and a reason', async ({
        expectCreated
      }) => {
        await expectCreated(
          withWasteItems([hazardousItem], {
            consignmentNote: { reasonForNoCode }
          })
        )
      })
    })

    describe("Scenario: A Receipt isn't created when hazardous waste has neither a consignment code nor a reason", () => {
      test('rejects a code and a reason that are not provided, saying a reason is required', async ({
        expectRejected
      }) => {
        await expectRejected(
          withWasteItems([hazardousItem], { consignmentNote: {} }),
          [reasonRequired]
        )
      })

      test('rejects a receipt with no consignment note at all, saying a code or a reason is required', async ({
        expectRejected
      }) => {
        await expectRejected(withWasteItems([hazardousItem]), [
          consignmentNoteRequired
        ])
      })
    })

    describe("Scenario: A Receipt isn't created when any one of several wastes is hazardous and has neither a consignment code nor a reason", () => {
      test('rejects one hazardous and one non-hazardous waste with no consignment code or reason', async ({
        expectRejected
      }) => {
        await expectRejected(
          withWasteItems([nonHazardousItem, hazardousItem], {
            consignmentNote: {}
          }),
          [reasonRequired]
        )
      })
    })

    describe("Scenario Outline: A Receipt isn't created when the reason for no consignment code is null or empty", () => {
      test.for([
        ['""', '', 'OutOfRange', 'must NOT have fewer than 1 characters'],
        ['null', null, 'InvalidType', 'must be string']
      ])(
        'rejects a reason of %s rather than reading it as not provided',
        async (
          [_, reasonForNoCode, errorType, message],
          { expectRejected }
        ) => {
          await expectRejected(
            withWasteItems([hazardousItem], {
              consignmentNote: { reasonForNoCode }
            }),
            [
              {
                errorType,
                message,
                pointer: '/consignmentNote/reasonForNoCode'
              }
            ]
          )
        }
      )
    })

    describe("Scenario Outline: A Receipt isn't created when the consignment code is invalid", () => {
      test.for(['12345', 'ABC/123', 'SD1234567'])(
        'rejects a consignment code of %p as not in a recognised format',
        async (code, { expectRejected }) => {
          await expectRejected(
            withWasteItems([hazardousItem], { consignmentNote: { code } }),
            [
              {
                errorType: 'InvalidFormat',
                message: expect.stringMatching(/^must match pattern /),
                pointer: '/consignmentNote/code'
              }
            ]
          )
        }
      )
    })

    describe("Scenario: A Receipt isn't created when both a consignment code and a reason are given", () => {
      test('rejects the reason as not permitted', async ({
        expectRejected
      }) => {
        await expectRejected(
          withWasteItems([hazardousItem], {
            consignmentNote: { ...consignmentNote, reasonForNoCode }
          }),
          [
            {
              errorType: 'NotAllowed',
              message: "Not allowed when 'code' is provided",
              pointer: '/consignmentNote/reasonForNoCode'
            }
          ]
        )
      })
    })

    describe("Scenario: A Receipt isn't created when any one of several wastes is described with missing or invalid details", () => {
      test('reports each invalid detail against the waste it belongs to', async ({
        expectRejected
      }) => {
        await expectRejected(
          withWasteItems([
            nonHazardousItem,
            {
              ...nonHazardousItem,
              classification: { ewcCodes: ['999999'], pops, hazardous }
            }
          ]),
          [
            {
              errorType: 'NotProvided',
              message: "'wasteDescription' is required",
              pointer: '/wasteItems/1/classification/wasteDescription'
            },
            ewcCodeNotRecognised('/wasteItems/1/classification/ewcCodes/0')
          ]
        )
      })
    })
  })

  describe('Feature: Declaring persistent organic pollutants when creating a receipt of undocumented waste', () => {
    const withPops = (pops) =>
      withWasteItems([
        {
          ...nonHazardousItem,
          classification: { ...nonHazardousItem.classification, pops }
        }
      ])
    const withComponents = (components) =>
      withPops({ ...popsPresent, components })

    const popsPointer = '/wasteItems/0/classification/pops'
    const componentPointer = (index, field) =>
      `${popsPointer}/components/${index}/${field}`

    describe('Scenario: A Receipt is created when the waste is declared as not containing POPs', () => {
      test('creates the receipt', async ({ expectCreated }) => {
        await expectCreated(withPops({ isPresent: false }))
      })
    })

    describe('Scenario Outline: A Receipt is created when a POP is declared with an amount', () => {
      // HBCDD in the scenario is HBCD in the reference data.
      test.for([
        ['PFOA', 0.5],
        ['PFOS', 12],
        ['HBCD', 0.001]
      ])(
        'creates the receipt with a POP code of %s and an amount of %s mg/kg',
        async ([code, amount], { expectCreated }) => {
          await expectCreated(
            withComponents([{ code, unit: 'MG_PER_KG', amount }])
          )
        }
      )
    })

    describe('Scenario Outline: A Receipt is created when a POP is declared against its threshold', () => {
      test.for([
        ['less than', 'LESS_THAN'],
        ['equal to', 'EQUAL_TO'],
        ['greater than', 'GREATER_THAN']
      ])(
        'creates the receipt with a PFOA concentration %s its threshold',
        async ([_, threshold], { expectCreated }) => {
          await expectCreated(withComponents([{ code: 'PFOA', threshold }]))
        }
      )
    })

    describe('Scenario Outline: A Receipt is created when the source of the POP details is declared', () => {
      test.for([
        ['Government guidance', 'GUIDANCE'],
        ['Provided with the waste', 'PROVIDED_WITH_WASTE'],
        ['Own testing or analysis', 'OWN_TESTING']
      ])(
        'creates the receipt with a source of %s',
        async ([_, componentsSource], { expectCreated }) => {
          await expectCreated(withPops({ ...popsPresent, componentsSource }))
        }
      )
    })

    describe('Scenario: A Receipt is created when more than one POP is declared', () => {
      test('creates the receipt with a code and an amount or threshold for each POP', async ({
        expectCreated
      }) => {
        await expectCreated(
          withComponents([
            { code: 'PFOA', unit: 'MG_PER_KG', amount: 0.5 },
            { code: 'PFOS', threshold: 'GREATER_THAN' }
          ])
        )
      })
    })

    describe("Scenario Outline: A Receipt isn't created when whether the waste contains POPs is missing or invalid", () => {
      // Examples: Not provided or empty
      test('rejects whether the waste contains POPs not being provided, as required', async ({
        expectRejected
      }) => {
        await expectRejected(withPops({}), [
          {
            errorType: 'NotProvided',
            message: "'isPresent' is required",
            pointer: `${popsPointer}/isPresent`
          }
        ])
      })

      // Examples: Not recognised. "" isn't true or false either.
      test.for(['', 'Maybe', 'Unknown'])(
        'rejects whether the waste contains POPs of %p as not true or false',
        async (isPresent, { expectRejected }) => {
          await expectRejected(withPops({ isPresent }), [
            {
              errorType: 'InvalidType',
              message: 'must be boolean',
              pointer: `${popsPointer}/isPresent`
            }
          ])
        }
      )

      test('rejects POPs not being declared at all', async ({
        expectRejected
      }) => {
        const { pops: _, ...withoutPops } = nonHazardousItem.classification
        await expectRejected(
          withWasteItems([
            { ...nonHazardousItem, classification: withoutPops }
          ]),
          [
            {
              errorType: 'NotProvided',
              message: "'pops' is required",
              pointer: popsPointer
            }
          ]
        )
      })
    })

    describe("Scenario: A Receipt isn't created when POP details are given for waste declared as not containing POPs", () => {
      test('rejects the POP details as not permitted', async ({
        expectRejected
      }) => {
        await expectRejected(withPops({ ...popsPresent, isPresent: false }), [
          {
            errorType: 'NotAllowed',
            message: "Not allowed unless 'isPresent' is true",
            pointer: `${popsPointer}/componentsSource`
          },
          {
            errorType: 'NotAllowed',
            message: "Not allowed unless 'isPresent' is true",
            pointer: `${popsPointer}/components`
          }
        ])
      })
    })

    describe("Scenario: A Receipt isn't created when the waste contains POPs but none are declared", () => {
      test('rejects no POPs being declared, saying at least one is required', async ({
        expectRejected
      }) => {
        const { components, ...withoutComponents } = popsPresent
        await expectRejected(withPops(withoutComponents), [
          {
            errorType: 'NotProvided',
            message: "Required when 'isPresent' is true",
            pointer: `${popsPointer}/components`
          }
        ])
      })

      test('rejects an empty list of POPs, saying at least one is required', async ({
        expectRejected
      }) => {
        await expectRejected(withComponents([]), [
          {
            errorType: 'OutOfRange',
            message: 'must NOT have fewer than 1 items',
            pointer: `${popsPointer}/components`
          }
        ])
      })
    })

    describe("Scenario Outline: A Receipt isn't created when the POP code is missing or invalid", () => {
      // Examples: Not provided or empty
      test('rejects a POP code that is not provided, as required', async ({
        expectRejected
      }) => {
        await expectRejected(
          withComponents([{ unit: 'MG_PER_KG', amount: 0.5 }]),
          [
            {
              errorType: 'NotProvided',
              message: "'code' is required",
              pointer: componentPointer(0, 'code')
            }
          ]
        )
      })

      test('rejects a POP code of ""', async ({ expectRejected }) => {
        await expectRejected(withComponents([{ ...popComponent, code: '' }]), [
          {
            errorType: 'OutOfRange',
            message: 'must NOT have fewer than 1 characters',
            pointer: componentPointer(0, 'code')
          }
        ])
      })

      // Examples: Not recognised
      test.for(['Mercury', 'ABC123'])(
        'rejects a POP code of %p as not recognised',
        async (code, { expectRejected }) => {
          await expectRejected(withComponents([{ ...popComponent, code }]), [
            {
              errorType: 'InvalidValue',
              message: 'must be a recognised POP code',
              pointer: componentPointer(0, 'code')
            }
          ])
        }
      )
    })

    describe("Scenario: A Receipt isn't created when a POP has neither an amount nor a threshold", () => {
      test('rejects the POP, saying an amount or threshold is required', async ({
        expectRejected
      }) => {
        await expectRejected(withComponents([{ code: 'PFOA' }]), [
          {
            errorType: 'NotProvided',
            message: "Required when 'amount' is not provided",
            pointer: componentPointer(0, 'threshold')
          }
        ])
      })
    })

    describe("Scenario: A Receipt isn't created when a POP has both an amount and a threshold", () => {
      test('rejects the threshold, saying only one of the two is permitted', async ({
        expectRejected
      }) => {
        await expectRejected(
          withComponents([{ ...popComponent, threshold: 'LESS_THAN' }]),
          [
            {
              errorType: 'NotAllowed',
              message: "Not allowed when 'amount' is provided",
              pointer: componentPointer(0, 'threshold')
            }
          ]
        )
      })
    })

    describe("Scenario: A Receipt isn't created when a POP has an amount but no unit", () => {
      test('rejects the POP, saying a unit is required', async ({
        expectRejected
      }) => {
        await expectRejected(withComponents([{ code: 'PFOA', amount: 0.5 }]), [
          {
            errorType: 'NotProvided',
            message: "Required when 'amount' is provided",
            pointer: componentPointer(0, 'unit')
          }
        ])
      })
    })

    describe("Scenario Outline: A Receipt isn't created when the POP unit is invalid", () => {
      // Examples: Not recognised, including in the wrong case.
      test.for(['', 'mg_per_kg', 'MG/KG', 'PPM'])(
        'rejects a POP unit of %p as not recognised',
        async (unit, { expectRejected }) => {
          await expectRejected(withComponents([{ ...popComponent, unit }]), [
            {
              errorType: 'InvalidValue',
              message: "must be one of: 'MG_PER_KG'",
              pointer: componentPointer(0, 'unit')
            }
          ])
        }
      )
    })

    describe("Scenario Outline: A Receipt isn't created when the POP amount is invalid", () => {
      // Examples: Not a number. An amount that isn't known is left out,
      // and a threshold given instead.
      test.for(['', null, '0.5'])(
        'rejects a POP amount of %p as not a number',
        async (amount, { expectRejected }) => {
          await expectRejected(withComponents([{ ...popComponent, amount }]), [
            {
              errorType: 'InvalidType',
              message: 'must be number',
              pointer: componentPointer(0, 'amount')
            }
          ])
        }
      )

      // Examples: Not greater than 0
      test.for([0, -1])(
        'rejects a POP amount of %p as not greater than 0',
        async (amount, { expectRejected }) => {
          await expectRejected(withComponents([{ ...popComponent, amount }]), [
            {
              errorType: 'OutOfRange',
              message: 'must be > 0',
              pointer: componentPointer(0, 'amount')
            }
          ])
        }
      )
    })

    describe("Scenario Outline: A Receipt isn't created when the POP threshold is invalid", () => {
      test.for(['Greater than', 'Above'])(
        'rejects a POP threshold of %p as not recognised',
        async (threshold, { expectRejected }) => {
          await expectRejected(withComponents([{ code: 'PFOA', threshold }]), [
            {
              errorType: 'InvalidValue',
              message:
                "must be one of: 'LESS_THAN', 'EQUAL_TO', 'GREATER_THAN'",
              pointer: componentPointer(0, 'threshold')
            }
          ])
        }
      )
    })

    describe("Scenario Outline: A Receipt isn't created when the source of the POP details is missing or invalid", () => {
      // Examples: Not provided or empty
      test('rejects a source that is not provided, as required', async ({
        expectRejected
      }) => {
        const { componentsSource, ...withoutSource } = popsPresent
        await expectRejected(withPops(withoutSource), [
          {
            errorType: 'NotProvided',
            message: "Required when 'isPresent' is true",
            pointer: `${popsPointer}/componentsSource`
          }
        ])
      })

      // Examples: Not recognised. "" isn't one of the sources either.
      test.for(['', 'Supplier', 'Unknown'])(
        'rejects a source of %p as not recognised',
        async (componentsSource, { expectRejected }) => {
          await expectRejected(withPops({ ...popsPresent, componentsSource }), [
            {
              errorType: 'InvalidValue',
              message:
                "must be one of: 'GUIDANCE', 'PROVIDED_WITH_WASTE', 'OWN_TESTING'",
              pointer: `${popsPointer}/componentsSource`
            }
          ])
        }
      )
    })

    describe("Scenario: A Receipt isn't created when any one of several POPs is declared with missing or invalid details", () => {
      test('reports each invalid detail against the POP it belongs to', async ({
        expectRejected
      }) => {
        await expectRejected(
          withComponents([
            popComponent,
            { code: 'ABC123', unit: 'MG_PER_KG', amount: 0 },
            { threshold: 'Above' }
          ]),
          [
            {
              errorType: 'OutOfRange',
              message: 'must be > 0',
              pointer: componentPointer(1, 'amount')
            },
            {
              errorType: 'NotProvided',
              message: "'code' is required",
              pointer: componentPointer(2, 'code')
            },
            {
              errorType: 'InvalidValue',
              message:
                "must be one of: 'LESS_THAN', 'EQUAL_TO', 'GREATER_THAN'",
              pointer: componentPointer(2, 'threshold')
            },
            {
              errorType: 'InvalidValue',
              message: 'must be a recognised POP code',
              pointer: componentPointer(1, 'code')
            }
          ]
        )
      })
    })
  })

  describe('Feature: Declaring the hazardous properties of the waste', () => {
    const withHazardous = (hazardous, extra) =>
      withWasteItems(
        [
          {
            ...nonHazardousItem,
            classification: { ...nonHazardousItem.classification, hazardous }
          }
        ],
        extra
      )
    // Hazardous waste needs a consignment note, which these scenarios
    // aren't about.
    const withHazardousProperties = (hazardous) =>
      withHazardous(hazardous, { consignmentNote })

    const { codes: _, ...withoutCodes } = hazardousPresent

    const hazardousPointer = '/wasteItems/0/classification/hazardous'
    const codesPointer = `${hazardousPointer}/codes`
    const componentsPointer = `${hazardousPointer}/components`
    const quoted = (code) => `'${code}'`
    const hpCodes = [
      'HP_1',
      'HP_2',
      'HP_3',
      'HP_4',
      'HP_5',
      'HP_6',
      'HP_7',
      'HP_8',
      'HP_9',
      'HP_10',
      'HP_11',
      'HP_12',
      'HP_13',
      'HP_14',
      'HP_15',
      'HP_POP'
    ]
    const codeNotRecognised = (pointer) => ({
      errorType: 'InvalidValue',
      message: `must be one of: ${hpCodes.map(quoted).join(', ')}`,
      pointer
    })

    describe('Scenario: A Receipt is created when the waste is declared as having no hazardous properties', () => {
      test('creates the receipt', async ({ expectCreated }) => {
        await expectCreated(withHazardous({ isPresent: false }))
      })
    })

    describe('Scenario Outline: A Receipt is created when hazardous properties are declared', () => {
      test.for([[['HP_4']], [['HP_4', 'HP_8']]])(
        'creates the receipt with codes %p',
        async ([codes], { expectCreated }) => {
          await expectCreated(
            withHazardousProperties({ ...hazardousPresent, codes })
          )
        }
      )
    })

    describe("Scenario Outline: A Receipt isn't created when whether the waste has hazardous properties is missing or invalid", () => {
      test('rejects whether the waste has hazardous properties not being provided, as required', async ({
        expectRejected
      }) => {
        await expectRejected(withHazardous({}), [
          {
            errorType: 'NotProvided',
            message: "'isPresent' is required",
            pointer: `${hazardousPointer}/isPresent`
          }
        ])
      })

      // "" isn't true or false either.
      test.for(['', 'Maybe', 'Unknown'])(
        'rejects whether the waste has hazardous properties of %p as not true or false',
        async (isPresent, { expectRejected }) => {
          await expectRejected(withHazardous({ isPresent }), [
            {
              errorType: 'InvalidType',
              message: 'must be boolean',
              pointer: `${hazardousPointer}/isPresent`
            }
          ])
        }
      )

      test('rejects hazardous properties not being declared at all', async ({
        expectRejected
      }) => {
        const { hazardous: _, ...withoutHazardous } =
          nonHazardousItem.classification
        await expectRejected(
          withWasteItems([
            { ...nonHazardousItem, classification: withoutHazardous }
          ]),
          [
            {
              errorType: 'NotProvided',
              message: "'hazardous' is required",
              pointer: hazardousPointer
            }
          ]
        )
      })
    })

    describe("Scenario Outline: A Receipt isn't created when the waste has hazardous properties but the codes are missing or invalid", () => {
      test('rejects codes not being provided, saying they are required', async ({
        expectRejected
      }) => {
        await expectRejected(withHazardousProperties(withoutCodes), [
          {
            errorType: 'NotProvided',
            message: "Required when 'isPresent' is true",
            pointer: codesPointer
          }
        ])
      })

      test('rejects an empty list of codes, saying at least one is required', async ({
        expectRejected
      }) => {
        await expectRejected(
          withHazardousProperties({ ...hazardousPresent, codes: [] }),
          [
            {
              errorType: 'OutOfRange',
              message: 'must NOT have fewer than 1 items',
              pointer: codesPointer
            }
          ]
        )
      })

      test('rejects codes of "" as not a list', async ({ expectRejected }) => {
        await expectRejected(
          withHazardousProperties({ ...hazardousPresent, codes: '' }),
          [
            {
              errorType: 'InvalidType',
              message: 'must be array',
              pointer: codesPointer
            }
          ]
        )
      })

      test.for(['HP_22', 'Flammable'])(
        'rejects a code of %p as not recognised',
        async (code, { expectRejected }) => {
          await expectRejected(
            withHazardousProperties({ ...hazardousPresent, codes: [code] }),
            [codeNotRecognised(`${codesPointer}/0`)]
          )
        }
      )

      test('reports each unrecognised code against that code', async ({
        expectRejected
      }) => {
        await expectRejected(
          withHazardousProperties({
            ...hazardousPresent,
            codes: ['HP01', 'HP_99']
          }),
          [
            codeNotRecognised(`${codesPointer}/0`),
            codeNotRecognised(`${codesPointer}/1`)
          ]
        )
      })
    })

    describe("Scenario: A Receipt isn't created when codes are given for waste declared as having no hazardous properties", () => {
      test('rejects the codes as not permitted', async ({ expectRejected }) => {
        await expectRejected(
          withHazardous({ isPresent: false, codes: ['HP_4'] }),
          [
            {
              errorType: 'NotAllowed',
              message: "Not allowed unless 'isPresent' is true",
              pointer: codesPointer
            }
          ]
        )
      })
    })

    describe("Scenario: A Receipt isn't created when several wastes declare invalid hazardous properties", () => {
      test('reports each invalid declaration against the waste it belongs to', async ({
        expectRejected
      }) => {
        const withDeclaration = (hazardous) => ({
          ...nonHazardousItem,
          classification: { ...nonHazardousItem.classification, hazardous }
        })
        await expectRejected(
          withWasteItems(
            [
              withDeclaration({ isPresent: 'Maybe' }),
              withDeclaration({ ...hazardousPresent, codes: ['HP_99'] })
            ],
            { consignmentNote }
          ),
          [
            {
              errorType: 'InvalidType',
              message: 'must be boolean',
              pointer: '/wasteItems/0/classification/hazardous/isPresent'
            },
            codeNotRecognised('/wasteItems/1/classification/hazardous/codes/0')
          ]
        )
      })
    })

    describe('Scenario Outline: A Receipt is created when hazardous components are declared', () => {
      test.for([
        [[hazardousComponent]],
        [[{ name: 'Lead compounds', threshold: 'GREATER_THAN' }]],
        [
          [
            hazardousComponent,
            { name: 'Lead compounds', threshold: 'EQUAL_TO' }
          ]
        ]
      ])(
        'creates the receipt with components %j',
        async ([components], { expectCreated }) => {
          await expectCreated(
            withHazardousProperties({ ...hazardousPresent, components })
          )
        }
      )
    })

    describe('Scenario: A Receipt is created when no hazardous components need reporting', () => {
      test('creates the receipt with a source and no components', async ({
        expectCreated
      }) => {
        const { components: _, ...withoutComponents } = hazardousPresent
        await expectCreated(
          withHazardousProperties({
            ...withoutComponents,
            isComponentsNotApplicable: true
          })
        )
      })
    })

    describe("Scenario: A Receipt isn't created when hazardous details are given for waste declared as having no hazardous properties", () => {
      test('rejects each detail as not permitted', async ({
        expectRejected
      }) => {
        const notAllowed = (field) => ({
          errorType: 'NotAllowed',
          message: "Not allowed unless 'isPresent' is true",
          pointer: `${hazardousPointer}/${field}`
        })
        await expectRejected(
          withHazardous({ ...hazardousPresent, isPresent: false }),
          [
            notAllowed('codes'),
            notAllowed('componentsSource'),
            notAllowed('isComponentsNotApplicable'),
            notAllowed('components')
          ]
        )
      })
    })

    describe("Scenario: A Receipt isn't created when the waste is hazardous but neither components nor not applicable are declared", () => {
      test('rejects no components, saying they are required', async ({
        expectRejected
      }) => {
        const { components: _, ...withoutComponents } = hazardousPresent
        await expectRejected(withHazardousProperties(withoutComponents), [
          {
            errorType: 'NotProvided',
            message: "Required when 'isComponentsNotApplicable' is false",
            pointer: componentsPointer
          }
        ])
      })

      test('rejects the source not being provided, saying it is required', async ({
        expectRejected
      }) => {
        const { componentsSource: _, ...withoutSource } = hazardousPresent
        await expectRejected(withHazardousProperties(withoutSource), [
          {
            errorType: 'NotProvided',
            message: "Required when 'isPresent' is true",
            pointer: `${hazardousPointer}/componentsSource`
          }
        ])
      })
    })

    describe("Scenario: A Receipt isn't created when components are given although declared not applicable", () => {
      test('rejects the components as not permitted', async ({
        expectRejected
      }) => {
        await expectRejected(
          withHazardousProperties({
            ...hazardousPresent,
            isComponentsNotApplicable: true
          }),
          [
            {
              errorType: 'NotAllowed',
              message: "Not allowed when 'isComponentsNotApplicable' is true",
              pointer: componentsPointer
            }
          ]
        )
      })
    })

    describe("Scenario: A Receipt isn't created when any one of several hazardous components is declared with missing or invalid details", () => {
      test('reports each invalid detail against the component it belongs to', async ({
        expectRejected
      }) => {
        await expectRejected(
          withHazardousProperties({
            ...hazardousPresent,
            components: [
              hazardousComponent,
              { name: 'Arsenic', unit: 'MG_PER_KG', amount: 0 },
              { threshold: 'LESS_THAN' }
            ]
          }),
          [
            {
              errorType: 'OutOfRange',
              message: 'must be > 0',
              pointer: `${componentsPointer}/1/amount`
            },
            {
              errorType: 'NotProvided',
              message: "'name' is required",
              pointer: `${componentsPointer}/2/name`
            },
            {
              errorType: 'InvalidValue',
              message: "must be one of: 'EQUAL_TO', 'GREATER_THAN'",
              pointer: `${componentsPointer}/2/threshold`
            }
          ]
        )
      })
    })

    describe('Scenario: A Receipt is created without a consignment note when a hazardous EWC code is declared as having no hazardous properties', () => {
      test('creates the receipt for fluorescent tubes declared as not hazardous', async ({
        expectCreated
      }) => {
        await expectCreated(
          withWasteItems([
            {
              ...nonHazardousItem,
              classification: {
                ...hazardousWasteItem.classification,
                hazardous: { isPresent: false }
              }
            }
          ])
        )
      })
    })

    describe("Scenario: A Receipt isn't created without a consignment note when a non-hazardous EWC code is declared as having hazardous properties", () => {
      test('rejects the receipt, saying a consignment note is required', async ({
        expectRejected
      }) => {
        await expectRejected(
          withHazardous({ ...hazardousPresent, codes: ['HP_4'] }),
          [consignmentNoteRequired]
        )
      })
    })
  })

  describe('Feature: Recording when the waste was actually received, with no delivery record', () => {
    const withReceiptDateTime = (value = receiptDateTime) =>
      withWasteItems([nonHazardousItem], { receiptDateTime: value })

    describe('Scenario: A receipt is recorded when a valid date and time of receipt is declared with no delivery record', () => {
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
})
