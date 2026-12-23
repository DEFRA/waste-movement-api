import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { test as integrationTest } from '#test/integration/helpers/fixtures.js'
import { expectStandardHeaders } from '#test/integration/helpers/expect-standard-headers.js'
import { describeBetaEndpointTests } from '#test/integration/helpers/beta-endpoint-tests.js'
import { apiCode1 } from '#test/data/api-codes.js'
import {
  forwardedClient,
  forwardedOrganisationId
} from '#test/data/organisation-headers.js'
import { ObjectId } from 'mongodb'
import { fromPayload } from '#/common/data/payload.js'
import { expectProblemResponse } from '#test/integration/helpers/expect-problem-response.js'
import { expectResponseBodyHasCorrectShape } from '#test/integration/helpers/expect-response-body-has-shape.js'
import {
  receiptDateTime,
  collectionDateTime,
  brokerOrDealerEntry,
  carrier,
  collectionSite,
  consignmentNote,
  deliveryDateTime,
  deliverySite,
  hazardousWasteItem,
  receiver,
  supportingReference,
  physicalDetails,
  treatment,
  wasteItem
} from '../schemas/test-helpers.js'
import { collectionName, version } from '../index.js'
import { createdMeta } from '../data/test-helpers.js'

const { apiVersion } = version

const intendedCarriers = [carrier]
const deliveryDetails = { carrier, deliveryDateTime, deliverySite }
const intendedReceivers = [receiver]
const wasteItems = [wasteItem]
// Receipts need at least one treatment (on every waste item, for an
// undocumented receipt); creating a movement forbids them.
const treatments = [treatment]
const receiptWasteItems = [{ ...wasteItem, treatments }]
const minimalMovement = {
  producer: { wasteSource: 'HOUSEHOLD' },
  collectionDateTime,
  collectionSite,
  intendedCarriers,
  intendedReceivers,
  wasteItems
}
const isDutyOfCareConfirmed = true

// The body of the request an entity's document refers to, checking the
// request records who sent it
const sentPayload = async (service, { requestId }) => {
  const request = await version.requests.findRequestRecord(
    service.db,
    requestId
  )
  expect(request).toMatchObject({
    orgId: forwardedOrganisationId,
    ...forwardedClient
  })
  return fromPayload(request.payload)
}

const test = integrationTest.extend({
  // Creates a movement, e.g. createMovement({ wasteItems }), returning its ID
  createMovement: async ({ api }, use) => {
    await use(async (overrides = {}) => {
      const { body } = await api(`/${apiVersion}/movements`, {
        method: 'POST',
        body: { ...minimalMovement, ...overrides }
      })
      return body.data.movementId
    })
  },

  // A minimal movement's ID, for tests that need one to exist
  movementId: async ({ createMovement }, use) => {
    await use(await createMovement())
  }
})

describe(apiVersion, () => {
  // Shared error formatting and RFC9457 compliance tests
  describeBetaEndpointTests(apiVersion, {
    apiCode1,
    minimalProducer: minimalMovement
  })

  describe(`POST /${apiVersion}/movements`, () => {
    test('creates a movement with minimal payload', async ({
      api,
      service
    }) => {
      const producer = { wasteSource: 'HOUSEHOLD' }
      const { status, body, headers } = await api(`/${apiVersion}/movements`, {
        method: 'POST',
        body: {
          producer,
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems
        }
      })

      expect(status).toEqual(HTTP_STATUS.CREATED)
      expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
      expect(body).toEqual({
        data: { movementId: expect.any(String) },
        meta: createdMeta(),
        validation: { warnings: [] }
      })
      expectStandardHeaders(headers)

      const { movementId } = body.data
      const movement = await service.db
        .collection(collectionName('movements'))
        .findOne({ movementId })

      expect(movement).toMatchObject({
        _id: expect.any(ObjectId),
        movementId,
        orgId: forwardedOrganisationId,
        revision: 0,
        isHazardous: false,
        createdAt: expect.any(Date)
      })
      expect(await sentPayload(service, movement)).toMatchObject({
        producer,
        wasteItems
      })
    })

    test('creates a movement with producer payload', async ({
      api,
      service
    }) => {
      const producer = { wasteSource: 'HOUSEHOLD' }
      const { status, body, headers } = await api(`/${apiVersion}/movements`, {
        method: 'POST',
        body: {
          producer,
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems
        }
      })

      expect(status).toEqual(HTTP_STATUS.CREATED)
      expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
      expect(body).toMatchObject({
        data: { movementId: expect.any(String) },
        meta: createdMeta(),
        validation: { warnings: [] }
      })
      expectStandardHeaders(headers)

      const { movementId } = body.data
      const movement = await service.db
        .collection(collectionName('movements'))
        .findOne({ movementId })

      expect(movement).toMatchObject({
        _id: expect.any(ObjectId),
        movementId,
        orgId: forwardedOrganisationId,
        createdAt: expect.any(Date)
      })
    })

    test('creates a movement with commercial producer', async ({
      api,
      service
    }) => {
      const producer = {
        wasteSource: 'COMMERCIAL',
        organisationName: 'ACME Waste Ltd',
        sicCode: '38110',
        authorisationNumber: 'EAS/P/123456',
        address: {
          fullAddress: '10 Industrial Way, Test City',
          postcode: 'TE1 2PQ'
        },
        contactDetails: {
          emailAddress: 'contact@acme.com'
        }
      }
      const { status, body, headers } = await api(`/${apiVersion}/movements`, {
        method: 'POST',
        body: {
          producer,
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems
        }
      })

      expect(status).toEqual(HTTP_STATUS.CREATED)
      expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
      expect(body).toMatchObject({
        data: { movementId: expect.any(String) },
        meta: createdMeta(),
        validation: { warnings: [] }
      })
      expectStandardHeaders(headers)

      const { movementId } = body.data
      const movement = await service.db
        .collection(collectionName('movements'))
        .findOne({ movementId })

      expect(movement).toMatchObject({
        _id: expect.any(ObjectId),
        movementId,
        orgId: forwardedOrganisationId,
        createdAt: expect.any(Date)
      })
    })
  })

  test(`POST /${apiVersion}/movements/{movementId}/collection creates a collection`, async ({
    api,
    service
  }) => {
    const createRes = await api(`/${apiVersion}/movements`, {
      method: 'POST',
      body: { ...minimalMovement }
    })
    const { movementId } = createRes.body.data

    const { status, body, headers } = await api(
      `/${apiVersion}/movements/${movementId}/collection`,
      {
        method: 'POST',
        body: {
          carrier,
          collectionDateTime,
          collectionSite,
          isDutyOfCareConfirmed
        }
      }
    )

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body).toEqual({
      data: { movementId },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expectStandardHeaders(headers)

    const collection = await service.db
      .collection(collectionName('collections'))
      .findOne({ movementId })

    expect(collection).toMatchObject({
      _id: expect.any(ObjectId),
      movementId,
      orgId: forwardedOrganisationId,
      requestId: headers.get('x-request-id'),
      createdAt: expect.any(Date)
    })
    expect(await sentPayload(service, collection)).toEqual({
      carrier,
      collectionDateTime,
      collectionSite,
      isDutyOfCareConfirmed
    })
  })

  test(`POST /${apiVersion}/movements/{movementId}/collection creates a collection with a brokerOrDealer and supportingReferences`, async ({
    api,
    createMovement,
    movementId
  }) => {
    const { status, body, headers } = await api(
      `/${apiVersion}/movements/${movementId}/collection`,
      {
        method: 'POST',
        body: {
          carrier,
          collectionDateTime,
          collectionSite,
          isDutyOfCareConfirmed,
          brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] },
          supportingReferences: [supportingReference]
        }
      }
    )

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body).toEqual({
      data: { movementId },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expectStandardHeaders(headers)
  })

  test(`POST /${apiVersion}/deliveries records a delivery`, async ({
    api,
    service
  }) => {
    const createRes = await api(`/${apiVersion}/movements`, {
      method: 'POST',
      body: { ...minimalMovement }
    })
    const { movementId } = createRes.body.data

    const { status, body, headers } = await api(`/${apiVersion}/deliveries`, {
      method: 'POST',
      body: { movementIds: [movementId], ...deliveryDetails }
    })

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body.data).toEqual({ deliveryId: expect.any(String) })
    expectStandardHeaders(headers)

    const { deliveryId } = body.data
    const delivery = await service.db
      .collection(collectionName('deliveries'))
      .findOne({ deliveryId })

    expect(delivery).toMatchObject({
      _id: expect.any(ObjectId),
      deliveryId,
      orgId: forwardedOrganisationId,
      requestId: headers.get('x-request-id'),
      movementIds: [movementId],
      wasteType: 'NON_HAZARDOUS',
      createdAt: expect.any(Date)
    })
    expect(await sentPayload(service, delivery)).toMatchObject({
      movementIds: [movementId]
    })
  })

  // hazardousWasteItem declares hazardous properties; hazardous waste needs a
  // consignment note.
  const hazardousMovement = {
    wasteItems: [hazardousWasteItem],
    consignmentNote
  }

  test(`POST /${apiVersion}/movements stores a hazardous waste item`, async ({
    service,
    createMovement
  }) => {
    const movementId = await createMovement(hazardousMovement)

    const movement = await service.db
      .collection(collectionName('movements'))
      .findOne({ movementId })

    expect(movement).toMatchObject({ movementId, isHazardous: true })
    expect((await sentPayload(service, movement)).wasteItems).toEqual([
      hazardousWasteItem
    ])
    expect(movement).not.toHaveProperty('wasteItems')
  })

  test(`POST /${apiVersion}/deliveries rejects a hazardous movement, to be delivered on its own`, async ({
    api,
    service,
    createMovement
  }) => {
    const nonHazardousId = await createMovement()
    const hazardousId = await createMovement(hazardousMovement)

    const { status, body } = await api(`/${apiVersion}/deliveries`, {
      method: 'POST',
      body: { movementIds: [nonHazardousId, hazardousId], ...deliveryDetails }
    })

    expect(status).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(body.detail).toEqual(
      `Hazardous Movement(s) must be delivered individually: ${hazardousId}`
    )
    expect(
      await service.db
        .collection(collectionName('deliveries'))
        .countDocuments({ movementIds: hazardousId })
    ).toBe(0)
  })

  test(`POST /${apiVersion}/movements/{movementId}/haz-delivery records a hazardous movement's delivery under its movement ID`, async ({
    api,
    service,
    createMovement
  }) => {
    const hazardousId = await createMovement(hazardousMovement)
    const deliver = () =>
      api(`/${apiVersion}/movements/${hazardousId}/haz-delivery`, {
        method: 'POST',
        body: deliveryDetails
      })

    const { status, body, headers } = await deliver()

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body.data).toEqual({ deliveryId: hazardousId })
    expectStandardHeaders(headers)

    const delivery = await service.db
      .collection(collectionName('deliveries'))
      .findOne({ deliveryId: hazardousId })
    expect(delivery).toMatchObject({
      orgId: forwardedOrganisationId,
      requestId: headers.get('x-request-id'),
      movementIds: [hazardousId],
      wasteType: 'HAZARDOUS',
      isCancelled: false
    })

    // The same request again is the request resubmitted
    expect((await deliver()).status).toEqual(HTTP_STATUS.CREATED)
  })

  test(`POST /${apiVersion}/deliveries/{deliveryId}/receipt records a receipt against a delivery`, async ({
    api,
    service
  }) => {
    const createMovementRes = await api(`/${apiVersion}/movements`, {
      method: 'POST',
      body: { ...minimalMovement }
    })
    const { movementId } = createMovementRes.body.data

    const createDeliveryRes = await api(`/${apiVersion}/deliveries`, {
      method: 'POST',
      body: { movementIds: [movementId], ...deliveryDetails }
    })
    const { deliveryId } = createDeliveryRes.body.data

    const { status, body, headers } = await api(
      `/${apiVersion}/deliveries/${deliveryId}/receipt`,
      {
        method: 'POST',
        body: {
          receiptDateTime,
          carrier,
          receiver,
          physicalDetails,
          treatments
        }
      }
    )

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body).toEqual({
      data: { deliveryId },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expectStandardHeaders(headers)

    const receipt = await service.db
      .collection(collectionName('receipts'))
      .findOne({ deliveryId })

    expect(receipt).toMatchObject({
      _id: expect.any(ObjectId),
      deliveryId,
      orgId: forwardedOrganisationId,
      requestId: headers.get('x-request-id'),
      createdAt: expect.any(Date)
    })
    expect(await sentPayload(service, receipt)).toEqual({
      receiptDateTime,
      carrier,
      receiver,
      physicalDetails,
      treatments
    })
  })

  test(`POST /${apiVersion}/receipts records an undocumented receipt`, async ({
    api,
    service
  }) => {
    const reasonForNoDeliveryId = 'No prior movement trail'
    const { status, body, headers } = await api(`/${apiVersion}/receipts`, {
      method: 'POST',
      body: {
        receiptDateTime,
        reasonForNoDeliveryId,
        carrier,
        receiver,
        wasteItems: receiptWasteItems
      }
    })

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body).toEqual({
      data: { undocumentedReceiptId: expect.any(String) },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expectStandardHeaders(headers)

    const { undocumentedReceiptId } = body.data
    const receipt = await service.db
      .collection(collectionName('undocumented-receipts'))
      .findOne({ undocumentedReceiptId })

    expect(receipt).toMatchObject({
      _id: expect.any(ObjectId),
      undocumentedReceiptId,
      orgId: forwardedOrganisationId,
      requestId: headers.get('x-request-id'),
      createdAt: expect.any(Date)
    })
    // No Delivery is created for it
    expect(
      await service.db
        .collection(collectionName('deliveries'))
        .countDocuments({ requestId: receipt.requestId })
    ).toBe(0)
    expect(await sentPayload(service, receipt)).toMatchObject({
      reasonForNoDeliveryId
    })
  })

  test(`POST /${apiVersion}/movements/{movementId}/collection creates a collection with specialHandlingRequirements`, async ({
    api,
    createMovement,
    movementId
  }) => {
    const { status, body, headers } = await api(
      `/${apiVersion}/movements/${movementId}/collection`,
      {
        method: 'POST',
        body: {
          carrier,
          collectionDateTime,
          collectionSite,
          isDutyOfCareConfirmed,
          specialHandlingRequirements: 'Handle with care and keep upright.'
        }
      }
    )

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body).toEqual({
      data: { movementId },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expectStandardHeaders(headers)
  })

  test(`POST /${apiVersion}/deliveries records a delivery with supportingReferences`, async ({
    api,
    createMovement,
    movementId
  }) => {
    const { status, body, headers } = await api(`/${apiVersion}/deliveries`, {
      method: 'POST',
      body: {
        movementIds: [movementId],
        ...deliveryDetails,
        supportingReferences: [supportingReference]
      }
    })

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body.data).toEqual({ deliveryId: expect.any(String) })
    expectStandardHeaders(headers)
  })

  test(`POST /${apiVersion}/deliveries/{deliveryId}/receipt records a receipt with a brokerOrDealer and supportingReferences`, async ({
    api,
    createMovement,
    movementId
  }) => {
    const createDeliveryRes = await api(`/${apiVersion}/deliveries`, {
      method: 'POST',
      body: { movementIds: [movementId], ...deliveryDetails }
    })
    const { deliveryId } = createDeliveryRes.body.data

    const { status, body, headers } = await api(
      `/${apiVersion}/deliveries/${deliveryId}/receipt`,
      {
        method: 'POST',
        body: {
          receiptDateTime,
          carrier,
          receiver,
          physicalDetails,
          treatments,
          brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] },
          supportingReferences: [supportingReference]
        }
      }
    )

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body).toEqual({
      data: { deliveryId },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expectStandardHeaders(headers)
  })

  test(`POST /${apiVersion}/receipts records an undocumented receipt with a brokerOrDealer and supportingReferences`, async ({
    api
  }) => {
    const { status, body, headers } = await api(`/${apiVersion}/receipts`, {
      method: 'POST',
      body: {
        receiptDateTime,
        reasonForNoDeliveryId: 'No prior movement trail',
        carrier,
        receiver,
        wasteItems: receiptWasteItems,
        brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] },
        supportingReferences: [supportingReference]
      }
    })

    expect(status).toEqual(HTTP_STATUS.CREATED)
    expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
    expect(body).toEqual({
      data: { undocumentedReceiptId: expect.any(String) },
      meta: createdMeta(),
      validation: { warnings: [] }
    })
    expectStandardHeaders(headers)
  })

  describe(`${apiVersion} specific error cases`, () => {
    test('rejects collection creation for non-existent movement', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements/25ZZZZZ0/collection`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          carrier,
          collectionDateTime,
          collectionSite,
          isDutyOfCareConfirmed
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.NOT_FOUND,
        type: 'not-found',
        instance: endpoint
      })
    })

    // apiCode is sent in the x-api-code header and resolved by the
    // external API, so the backend rejects it in the body.
    test('rejects collection creation with apiCode in the body', async ({
      api,
      createMovement,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          apiCode: apiCode1,
          carrier,
          collectionDateTime,
          collectionSite,
          isDutyOfCareConfirmed
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
    })

    test('rejects collection creation without a carrier', async ({
      api,
      createMovement,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {}
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          errorType: 'NotProvided',
          pointer: '/carrier'
        })
      )
    })

    // Scenario: A Collection isn't created when a carrier fails to submit a
    // duty of care.
    test('rejects collection creation without a duty of care confirmation', async ({
      api,
      createMovement,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: { carrier, collectionDateTime, collectionSite }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'isDutyOfCareConfirmed' is required",
          pointer: '/isDutyOfCareConfirmed'
        }
      ])
    })

    test('rejects collection creation when a brokerOrDealer is declared with no details', async ({
      api,
      createMovement,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          carrier,
          collectionDateTime,
          collectionSite,
          isDutyOfCareConfirmed,
          brokerOrDealer: { isPresent: true }
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          errorType: 'NotProvided',
          pointer: '/brokerOrDealer/items'
        })
      )
    })

    test('rejects collection creation when brokerOrDealer details are given without declaring involvement', async ({
      api,
      createMovement,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          carrier,
          collectionDateTime,
          collectionSite,
          isDutyOfCareConfirmed,
          brokerOrDealer: { isPresent: false, items: [brokerOrDealerEntry] }
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          errorType: 'NotAllowed',
          pointer: '/brokerOrDealer/items'
        })
      )
    })

    test('rejects collection creation when a supportingReference has an unrecognised label', async ({
      api,
      createMovement,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          carrier,
          collectionDateTime,
          collectionSite,
          isDutyOfCareConfirmed,
          supportingReferences: [
            { ...supportingReference, label: 'Not A Label' }
          ]
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          errorType: 'InvalidValue',
          pointer: '/supportingReferences/0/label'
        })
      )
    })

    test('rejects delivery recording without a carrier', async ({
      api,
      createMovement,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/deliveries`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: { movementIds: [movementId] }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          errorType: 'NotProvided',
          pointer: '/carrier'
        })
      )
    })

    test('rejects delivery recording with missing movementIds', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/deliveries`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: { carrier }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
    })

    test('rejects delivery recording with non-existent movement', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/deliveries`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: { movementIds: ['25ZZZZZ0'], ...deliveryDetails }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
      expect(response.body.detail).toEqual(
        'Movement ID(s) not recognised: 25ZZZZZ0'
      )
    })

    test('rejects receipt recording without a carrier', async ({ api }) => {
      const endpoint = `/${apiVersion}/receipts`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          receiptDateTime,
          reasonForNoDeliveryId: 'Some reasonForNoDeliveryId',
          receiver,
          wasteItems: receiptWasteItems
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          errorType: 'NotProvided',
          pointer: '/carrier'
        })
      )
    })

    test('rejects receipt recording without a receiver', async ({ api }) => {
      const endpoint = `/${apiVersion}/receipts`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          receiptDateTime,
          reasonForNoDeliveryId: 'Some reasonForNoDeliveryId',
          carrier,
          wasteItems: receiptWasteItems
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'receiver' is required",
          pointer: '/receiver'
        }
      ])
    })

    test('rejects receipt recording with a date and time of receipt in the future', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/receipts`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          receiptDateTime: '2099-01-01T09:00:00Z',
          reasonForNoDeliveryId: 'Some reasonForNoDeliveryId',
          carrier,
          receiver,
          wasteItems: receiptWasteItems
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'OutOfRange',
          message: 'must not be in the future',
          pointer: '/receiptDateTime'
        }
      ])
    })

    test('rejects receipt recording against a delivery without a date and time of receipt', async ({
      api,
      createMovement,
      movementId
    }) => {
      const createDeliveryRes = await api(`/${apiVersion}/deliveries`, {
        method: 'POST',
        body: { movementIds: [movementId], ...deliveryDetails }
      })
      const { deliveryId } = createDeliveryRes.body.data

      const endpoint = `/${apiVersion}/deliveries/${deliveryId}/receipt`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          receiptDateTime: '',
          carrier,
          receiver,
          physicalDetails,
          treatments
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'receiptDateTime' is required",
          pointer: '/receiptDateTime'
        }
      ])
    })

    test('rejects receipt recording against a delivery without a receiver', async ({
      api,
      createMovement,
      movementId
    }) => {
      const createDeliveryRes = await api(`/${apiVersion}/deliveries`, {
        method: 'POST',
        body: { movementIds: [movementId], ...deliveryDetails }
      })
      const { deliveryId } = createDeliveryRes.body.data

      const endpoint = `/${apiVersion}/deliveries/${deliveryId}/receipt`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          receiptDateTime,
          carrier,
          physicalDetails,
          treatments
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'receiver' is required",
          pointer: '/receiver'
        }
      ])
    })

    test('rejects receipt recording without waste items', async ({ api }) => {
      const endpoint = `/${apiVersion}/receipts`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          receiptDateTime,
          reasonForNoDeliveryId: 'Some reasonForNoDeliveryId',
          carrier,
          receiver
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'wasteItems' is required",
          pointer: '/wasteItems'
        }
      ])
    })

    test('rejects receipt recording against a delivery without treatments', async ({
      api,
      createMovement,
      movementId
    }) => {
      const createDeliveryRes = await api(`/${apiVersion}/deliveries`, {
        method: 'POST',
        body: { movementIds: [movementId], ...deliveryDetails }
      })
      const { deliveryId } = createDeliveryRes.body.data

      const endpoint = `/${apiVersion}/deliveries/${deliveryId}/receipt`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: { receiptDateTime, carrier, receiver, physicalDetails }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'treatments' is required",
          pointer: '/treatments'
        }
      ])
    })

    test('rejects receipt recording against a delivery when the total weight is not greater than 0', async ({
      api,
      createMovement,
      movementId
    }) => {
      const createDeliveryRes = await api(`/${apiVersion}/deliveries`, {
        method: 'POST',
        body: { movementIds: [movementId], ...deliveryDetails }
      })
      const { deliveryId } = createDeliveryRes.body.data

      const endpoint = `/${apiVersion}/deliveries/${deliveryId}/receipt`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          receiptDateTime,
          carrier,
          receiver,
          physicalDetails: {
            ...physicalDetails,
            totalWeight: { ...physicalDetails.totalWeight, amount: 0 }
          },
          treatments
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'OutOfRange',
          message: 'must be > 0',
          pointer: '/physicalDetails/totalWeight/amount'
        }
      ])
    })

    // apiCode is sent in the x-api-code header and resolved by the
    // external API, so the backend rejects it in the body.
    test('rejects receipt recording with apiCode in the body', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/receipts`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          receiptDateTime,
          apiCode: apiCode1,
          reasonForNoDeliveryId: 'Some reasonForNoDeliveryId',
          carrier,
          receiver,
          wasteItems: receiptWasteItems
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
    })

    // apiCode is sent in the x-api-code header and resolved by the
    // external API, so the backend rejects it in the body.
    test('rejects apiCode in the movement body', async ({ api }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          apiCode: apiCode1,
          producer: { wasteSource: 'HOUSEHOLD' },
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
    })

    // Scenario: A Movement isn't created when no intended carrier is declared.
    test('rejects a movement without intended carriers', async ({ api }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          producer: { wasteSource: 'HOUSEHOLD' },
          intendedReceivers,
          wasteItems
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          errorType: 'NotProvided',
          pointer: '/intendedCarriers'
        })
      )
    })

    test('rejects a movement without intended receivers', async ({ api }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          producer: { wasteSource: 'HOUSEHOLD' },
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          wasteItems
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'intendedReceivers' is required",
          pointer: '/intendedReceivers'
        }
      ])
    })

    test('rejects a movement with an empty list of intended receivers', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          apiCode: apiCode1,
          producer: { wasteSource: 'HOUSEHOLD' },
          intendedReceivers: [],
          wasteItems,
          collectionDateTime,
          collectionSite,
          intendedCarriers
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({ pointer: '/intendedReceivers' })
      )
    })

    test('rejects a movement without waste items', async ({ api }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          producer: { wasteSource: 'HOUSEHOLD' },
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'wasteItems' is required",
          pointer: '/wasteItems'
        }
      ])
    })

    test('rejects a movement whose loose waste item declares containers', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          producer: { wasteSource: 'HOUSEHOLD' },
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems: [
            {
              receiptDateTime,
              physicalDetails: {
                ...wasteItem.physicalDetails,
                containerType: 'LOO',
                containerCount: 1
              }
            }
          ]
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          errorType: 'InvalidValue',
          pointer: '/wasteItems/0/physicalDetails/containerCount'
        })
      )
    })

    test('rejects invalid producer wasteSource', async ({ api }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: { wasteSource: 'Invalid' }
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
    })

    test('reports a producer of the wrong type once', async ({ api }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          producer: 'fail',
          collectionDateTime,
          collectionSite,
          intendedCarriers: [carrier],
          intendedReceivers,
          wasteItems
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'InvalidType',
          message: 'must be object',
          pointer: '/producer'
        }
      ])
    })

    test('rejects commercial producer missing organisationName', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: {
            wasteSource: 'COMMERCIAL',
            sicCode: '38110',
            authorisationNumber: 'EAS/P/123456',
            address: { fullAddress: 'Test', postcode: 'TE1 2PQ' },
            emailAddress: 'test@example.com'
          }
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
    })

    test('rejects commercial producer with invalid sicCode format', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: {
            wasteSource: 'COMMERCIAL',
            organisationName: 'Test Org',
            sicCode: '123',
            authorisationNumber: 'EAS/P/123456',
            address: { fullAddress: 'Test', postcode: 'TE1 2PQ' },
            emailAddress: 'test@example.com'
          }
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
    })

    test('rejects commercial producer missing both email and phone', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: {
            wasteSource: 'COMMERCIAL',
            organisationName: 'Test Org',
            sicCode: '38110',
            authorisationNumber: 'EAS/P/123456',
            address: { fullAddress: 'Test', postcode: 'TE1 2PQ' }
          }
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
    })

    test('rejects commercial producer missing authorisation details', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: {
            wasteSource: 'COMMERCIAL',
            organisationName: 'Test Org',
            sicCode: '38110',
            address: { fullAddress: 'Test', postcode: 'TE1 2PQ' },
            emailAddress: 'test@example.com'
          }
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
    })

    test('rejects commercial producer with invalid postcode', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements`
      const response = await api(endpoint, {
        method: 'POST',
        requestId: randomUUID(),
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: {
            wasteSource: 'COMMERCIAL',
            organisationName: 'Test Org',
            sicCode: '38110',
            authorisationNumber: 'EAS/P/123456',
            address: { fullAddress: 'Test', postcode: 'INVALID' },
            emailAddress: 'test@example.com'
          }
        }
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint
      })
    })
  })

  describe('producer payload variants', () => {
    test('household producer with minimal fields', async ({ api }) => {
      const { status, body } = await api(`/${apiVersion}/movements`, {
        method: 'POST',
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: { wasteSource: 'HOUSEHOLD' }
        }
      })

      expect(status).toEqual(HTTP_STATUS.CREATED)
      expect(body.data).toHaveProperty('movementId')
    })

    test('municipal producer with full details', async ({ api }) => {
      const { status, body } = await api(`/${apiVersion}/movements`, {
        method: 'POST',
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: {
            wasteSource: 'MUNICIPAL',
            organisationName: 'Test Council',
            address: { fullAddress: 'Council Office', postcode: 'TE1 3ST' },
            contactDetails: { phoneNumber: '01234567890' },
            authorisationNumber: 'EAS/P/123456'
          }
        }
      })

      expect(status).toEqual(HTTP_STATUS.CREATED)
      expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
      expect(body.data).toHaveProperty('movementId')
    })

    test('commercial producer with reasonForNoAuthorisationNumber', async ({
      api
    }) => {
      const { status, body } = await api(`/${apiVersion}/movements`, {
        method: 'POST',
        body: {
          collectionDateTime,
          collectionSite,
          intendedCarriers,
          intendedReceivers,
          wasteItems,
          producer: {
            wasteSource: 'COMMERCIAL',
            organisationName: 'Test Company',
            sicCode: '38110',
            address: { fullAddress: '123 Test St', postcode: 'TE1 2PQ' },
            reasonForNoAuthorisationNumber: 'Exempt operation',
            contactDetails: { emailAddress: 'nobody@gmail.com' }
          }
        }
      })

      expect(status).toEqual(HTTP_STATUS.CREATED)
      expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
      expect(body.data).toHaveProperty('movementId')
    })
  })

  describe(`GET, PUT and DELETE /${apiVersion}/movements/{movementId}`, () => {
    // As the external API calls it, with a request ID for its problem responses
    const traced =
      (api) =>
      (path, options = {}) =>
        api(path, { requestId: randomUUID(), ...options })
    const otherOrganisation = {
      'x-dwt-organisation-id': '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
    }
    const xReason = '%"Driver asked for it, d%c5%b5r gwastraff"'
    const update = {
      ...minimalMovement,
      specialHandlingRequirements: 'Keep upright'
    }

    // A Movement's history entries, oldest first
    const historyOf = async (service, movementId) => {
      const { _id } = await version.movements.getMovementRecord(
        service.db,
        movementId
      )
      return version.history.findEntityHistory(service.db, 'movement', _id)
    }

    test('returns the Movement as it was created', async ({
      api,
      movementId
    }) => {
      const { status, body, headers } = await traced(api)(
        `/${apiVersion}/movements/${movementId}`
      )

      expect(status).toEqual(HTTP_STATUS.OK)
      expectStandardHeaders(headers)
      expect(body).toEqual({
        data: minimalMovement,
        meta: {
          revision: 1,
          createdAt: expect.any(String),
          updatedAt: body.meta.createdAt
        }
      })
    })

    test('updates a Movement, which is then returned as updated', async ({
      api,
      service,
      movementId
    }) => {
      const call = traced(api)
      const endpoint = `/${apiVersion}/movements/${movementId}`
      const created = await call(endpoint)

      const { status, body, headers } = await call(endpoint, {
        method: 'PUT',
        body: update,
        headers: { 'x-reason': xReason }
      })

      expect(status).toEqual(HTTP_STATUS.OK)
      expectStandardHeaders(headers)
      expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
      const updated = await call(endpoint)
      // The meta of what the update left, as its GET then gives it
      expect(body).toEqual({
        data: { movementId },
        meta: updated.body.meta,
        validation: { warnings: [] }
      })
      expect(updated.body.data).toEqual(update)
      expect(updated.body.meta).toMatchObject({
        revision: 2,
        createdAt: created.body.meta.createdAt
      })

      const [createdEntry, updatedEntry] = await historyOf(service, movementId)
      expect(createdEntry).toMatchObject({ revision: 0, action: 'created' })
      expect(updatedEntry).toMatchObject({
        revision: 1,
        action: 'updated',
        reason: 'Driver asked for it, dŵr gwastraff'
      })
      expect(await sentPayload(service, updatedEntry)).toEqual(update)
    })

    test('rejects an update without an x-reason', async ({
      api,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}`
      const response = await traced(api)(endpoint, {
        method: 'PUT',
        body: update
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'x-reason' is required",
          pointer: '/x-reason'
        }
      ])
    })

    test('cancels a Movement, which then cannot be read, updated or cancelled again', async ({
      api,
      service,
      movementId
    }) => {
      const call = traced(api)
      const endpoint = `/${apiVersion}/movements/${movementId}`

      const { status, body, headers } = await call(endpoint, {
        method: 'DELETE',
        headers: { 'x-reason': '%"Created twice by mistake"' }
      })

      expect(status).toEqual(HTTP_STATUS.NO_CONTENT)
      expectStandardHeaders(headers, { contentType: null })
      expect(body).toBeNull()

      for (const [options, detail] of [
        [{}, `Movement ${movementId} has been cancelled`],
        [
          {
            method: 'PUT',
            body: minimalMovement,
            headers: { 'x-reason': xReason }
          },
          `Movement ${movementId} has been cancelled, so it can't be updated`
        ],
        [
          { method: 'DELETE', headers: { 'x-reason': '%"Again"' } },
          `Movement ${movementId} has already been cancelled`
        ]
      ]) {
        const response = await call(endpoint, options)
        expectProblemResponse(response, {
          status: 410,
          type: 'gone',
          instance: endpoint
        })
        expect(response.body.detail).toEqual(detail)
      }

      // Nothing is deleted: the Movement is kept, cancelled, with its history
      expect(
        await version.movements.getMovementRecord(service.db, movementId)
      ).toMatchObject({ revision: 1, isCancelled: true })
      expect((await historyOf(service, movementId)).at(-1)).toMatchObject({
        revision: 1,
        action: 'cancelled',
        reason: 'Created twice by mistake'
      })
    })

    test('rejects a cancellation without an x-reason', async ({
      api,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}`
      const response = await traced(api)(endpoint, { method: 'DELETE' })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'x-reason' is required",
          pointer: '/x-reason'
        }
      ])
    })

    test.for([
      ['GET', {}],
      ['PUT', { method: 'PUT', body: minimalMovement }],
      ['DELETE', { method: 'DELETE' }]
    ])(
      "%s treats another organisation's Movement as not recognised",
      async ([, options], { api, movementId }) => {
        const endpoint = `/${apiVersion}/movements/${movementId}`
        const response = await traced(api)(endpoint, {
          ...options,
          headers: { 'x-reason': xReason, ...otherOrganisation }
        })

        expectProblemResponse(response, {
          status: HTTP_STATUS.NOT_FOUND,
          type: 'not-found',
          instance: endpoint
        })
        expect(response.body.detail).toEqual(
          `Movement ID not recognised: ${movementId}`
        )
      }
    )

    test('returns 404 for a Movement ID that has not been issued', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/movements/25ZZZZZ0`

      expectProblemResponse(await traced(api)(endpoint), {
        status: HTTP_STATUS.NOT_FOUND,
        type: 'not-found',
        instance: endpoint
      })
    })
  })

  describe(`GET, PUT and DELETE /${apiVersion}/movements/{movementId}/collection`, () => {
    // As the external API calls it, with a request ID for its problem responses
    const traced =
      (api) =>
      (path, options = {}) =>
        api(path, { requestId: randomUUID(), ...options })
    const otherOrganisation = {
      'x-dwt-organisation-id': '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
    }
    const xReason = '%"Carrier details corrected, d%c5%b5r gwastraff"'
    const collection = {
      carrier,
      collectionDateTime,
      collectionSite,
      isDutyOfCareConfirmed
    }
    const update = {
      ...collection,
      specialHandlingRequirements: 'Keep upright'
    }

    // A Collection's history entries, oldest first
    const historyOf = (service, { _id }) =>
      version.history.findEntityHistory(service.db, 'collection', _id)
    const storedCollection = (service, movementId) =>
      version.collections.findCollectionRecord(service.db, movementId)

    // A Movement with its Collection recorded, returning the Movement's ID
    const collectedMovementId = async (api, movementId) => {
      await api(`/${apiVersion}/movements/${movementId}/collection`, {
        method: 'POST',
        body: collection
      })
      return movementId
    }

    test('returns the Collection as it was recorded', async ({
      api,
      movementId
    }) => {
      await collectedMovementId(api, movementId)

      const { status, body, headers } = await traced(api)(
        `/${apiVersion}/movements/${movementId}/collection`
      )

      expect(status).toEqual(HTTP_STATUS.OK)
      expectStandardHeaders(headers)
      expect(body).toEqual({
        data: collection,
        meta: {
          revision: 1,
          createdAt: expect.any(String),
          updatedAt: body.meta.createdAt
        }
      })
    })

    test('returns 404 for a Movement with no Collection recorded', async ({
      api,
      movementId
    }) => {
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await traced(api)(endpoint)

      expectProblemResponse(response, {
        status: HTTP_STATUS.NOT_FOUND,
        type: 'not-found',
        instance: endpoint
      })
      expect(response.body.detail).toEqual(
        `No Collection has been recorded for Movement ${movementId}`
      )
    })

    test('updates a Collection, which is then returned as updated', async ({
      api,
      service,
      movementId
    }) => {
      await collectedMovementId(api, movementId)
      const call = traced(api)
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const recorded = await call(endpoint)

      const { status, body, headers } = await call(endpoint, {
        method: 'PUT',
        body: update,
        headers: { 'x-reason': xReason }
      })

      expect(status).toEqual(HTTP_STATUS.OK)
      expectStandardHeaders(headers)
      expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
      const updated = await call(endpoint)
      // The meta of what the update left, as its GET then gives it
      expect(body).toEqual({
        data: { movementId },
        meta: updated.body.meta,
        validation: { warnings: [] }
      })
      expect(updated.body.data).toEqual(update)
      expect(updated.body.meta).toMatchObject({
        revision: 2,
        createdAt: recorded.body.meta.createdAt
      })

      const [createdEntry, updatedEntry] = await historyOf(
        service,
        await storedCollection(service, movementId)
      )
      expect(createdEntry).toMatchObject({ revision: 0, action: 'created' })
      expect(updatedEntry).toMatchObject({
        revision: 1,
        action: 'updated',
        reason: 'Carrier details corrected, dŵr gwastraff'
      })
      expect(await sentPayload(service, updatedEntry)).toEqual(update)
    })

    test('rejects an update without an x-reason', async ({
      api,
      movementId
    }) => {
      await collectedMovementId(api, movementId)
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await traced(api)(endpoint, {
        method: 'PUT',
        body: update
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'x-reason' is required",
          pointer: '/x-reason'
        }
      ])
    })

    test('cancels a Collection, which is then not found, as if none had been recorded, until a new one is', async ({
      api,
      service,
      movementId
    }) => {
      await collectedMovementId(api, movementId)
      const call = traced(api)
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const cancelled = await storedCollection(service, movementId)

      const { status, body, headers } = await call(endpoint, {
        method: 'DELETE',
        headers: { 'x-reason': '%"Recorded twice by mistake"' }
      })

      expect(status).toEqual(HTTP_STATUS.NO_CONTENT)
      expectStandardHeaders(headers, { contentType: null })
      expect(body).toBeNull()

      for (const options of [
        {},
        { method: 'PUT', body: collection, headers: { 'x-reason': xReason } },
        { method: 'DELETE', headers: { 'x-reason': '%"Again"' } }
      ]) {
        const response = await call(endpoint, options)
        expectProblemResponse(response, {
          status: 404,
          type: 'not-found',
          instance: endpoint
        })
        expect(response.body.detail).toEqual(
          `No Collection has been recorded for Movement ${movementId}`
        )
      }

      // It's removed, its history kept
      expect(await storedCollection(service, movementId)).toBeNull()
      expect((await historyOf(service, cancelled)).at(-1)).toMatchObject({
        revision: 1,
        action: 'cancelled',
        reason: 'Recorded twice by mistake'
      })

      // A new Collection can then be recorded, and is returned
      await collectedMovementId(api, movementId)
      const recordedAgain = await call(endpoint)
      expect(recordedAgain.status).toEqual(HTTP_STATUS.OK)
      expect(recordedAgain.body.meta.revision).toEqual(1)
    })

    test('rejects a cancellation without an x-reason', async ({
      api,
      movementId
    }) => {
      await collectedMovementId(api, movementId)
      const endpoint = `/${apiVersion}/movements/${movementId}/collection`
      const response = await traced(api)(endpoint, { method: 'DELETE' })

      expectProblemResponse(response, {
        status: HTTP_STATUS.BAD_REQUEST,
        type: 'bad-request',
        instance: endpoint,
        shape: 'VALIDATION-ERROR'
      })
      expect(response.body.errors).toEqual([
        {
          errorType: 'NotProvided',
          message: "'x-reason' is required",
          pointer: '/x-reason'
        }
      ])
    })

    test.for([
      ['GET', {}],
      ['PUT', { method: 'PUT', body: collection }],
      ['DELETE', { method: 'DELETE' }]
    ])(
      "%s treats another organisation's Collection as not recognised",
      async ([, options], { api, movementId }) => {
        await collectedMovementId(api, movementId)
        const endpoint = `/${apiVersion}/movements/${movementId}/collection`
        const response = await traced(api)(endpoint, {
          ...options,
          headers: { 'x-reason': xReason, ...otherOrganisation }
        })

        expectProblemResponse(response, {
          status: HTTP_STATUS.NOT_FOUND,
          type: 'not-found',
          instance: endpoint
        })
        expect(response.body.detail).toEqual(
          `Movement ID not recognised: ${movementId}`
        )
      }
    )
  })

  describe(`GET /${apiVersion}/deliveries/{deliveryId}`, () => {
    // As the external API calls it, with a request ID for its problem responses
    const traced =
      (api) =>
      (path, options = {}) =>
        api(path, { requestId: randomUUID(), ...options })
    const otherOrganisation = {
      'x-dwt-organisation-id': '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
    }

    // Records a Delivery of the Movement, returning its Delivery ID
    const recordDelivery = async (api, body) => {
      const { body: recorded } = await api(`/${apiVersion}/deliveries`, {
        method: 'POST',
        body
      })
      return recorded.data.deliveryId
    }

    test('returns the Delivery with all the details submitted', async ({
      api,
      movementId
    }) => {
      const submitted = {
        movementIds: [movementId],
        ...deliveryDetails,
        supportingReferences: [supportingReference]
      }
      const deliveryId = await recordDelivery(api, submitted)

      const { status, body, headers } = await traced(api)(
        `/${apiVersion}/deliveries/${deliveryId}`
      )

      expect(status).toEqual(HTTP_STATUS.OK)
      expectStandardHeaders(headers)
      expect(body).toEqual({
        data: { ...submitted, deliveryId, wasteType: 'NON_HAZARDOUS' },
        meta: {
          revision: 1,
          createdAt: expect.any(String),
          updatedAt: body.meta.createdAt
        }
      })
    })

    test("treats another organisation's Delivery as not recognised", async ({
      api,
      movementId
    }) => {
      const deliveryId = await recordDelivery(api, {
        movementIds: [movementId],
        ...deliveryDetails
      })
      const endpoint = `/${apiVersion}/deliveries/${deliveryId}`

      const response = await traced(api)(endpoint, {
        headers: otherOrganisation
      })

      expectProblemResponse(response, {
        status: HTTP_STATUS.NOT_FOUND,
        type: 'not-found',
        instance: endpoint
      })
      expect(response.body.detail).toEqual(
        `Delivery ID not recognised: ${deliveryId}`
      )
    })

    test('returns 404 for a Delivery ID that has not been issued', async ({
      api
    }) => {
      const endpoint = `/${apiVersion}/deliveries/25KMT4Z1`

      const response = await traced(api)(endpoint)

      expectProblemResponse(response, {
        status: HTTP_STATUS.NOT_FOUND,
        type: 'not-found',
        instance: endpoint
      })
      expect(response.body.detail).toEqual(
        'Delivery ID not recognised: 25KMT4Z1'
      )
    })

    test('cancels a non-hazardous Delivery, after which it is gone', async ({
      api,
      movementId
    }) => {
      const deliveryId = await recordDelivery(api, {
        movementIds: [movementId],
        ...deliveryDetails
      })
      const endpoint = `/${apiVersion}/deliveries/${deliveryId}`
      const cancel = () =>
        traced(api)(endpoint, {
          method: 'DELETE',
          headers: { 'x-reason': '%"Delivered to the wrong site."' }
        })

      const { status, headers } = await cancel()

      expect(status).toEqual(HTTP_STATUS.NO_CONTENT)
      expectStandardHeaders(headers, { contentType: null })
      for (const response of [await traced(api)(endpoint), await cancel()]) {
        expectProblemResponse(response, {
          status: 410,
          type: 'gone',
          instance: endpoint
        })
      }
    })
  })

  describe(`GET, PUT and DELETE a Receipt, at /${apiVersion}/deliveries/{deliveryId}/receipt or, undocumented, /${apiVersion}/receipts/{undocumentedReceiptId}`, () => {
    // As the external API calls it, with a request ID for its problem responses
    const traced =
      (api) =>
      (path, options = {}) =>
        api(path, { requestId: randomUUID(), ...options })
    const otherOrganisation = {
      'x-dwt-organisation-id': '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
    }
    const xReason = '%"Receipt time corrected, d%c5%b5r gwastraff"'

    const documentedReceipt = {
      receiptDateTime,
      carrier,
      receiver,
      physicalDetails,
      treatments
    }
    const undocumentedReceipt = {
      receiptDateTime,
      reasonForNoDeliveryId: 'No prior movement trail',
      carrier,
      receiver,
      wasteItems: receiptWasteItems
    }

    const kinds = [
      {
        name: 'a Receipt recorded against a Delivery',
        entityType: 'receipt',
        idParam: 'deliveryId',
        endpoint: (deliveryId) =>
          `/${apiVersion}/deliveries/${deliveryId}/receipt`,
        stored: (service, deliveryId) =>
          version.receipts.findReceiptRecord(service.db, deliveryId),
        notRecognised: (deliveryId) =>
          `Delivery ID not recognised: ${deliveryId}`,
        // Its Delivery is still the organisation's
        cancelledDetail: (deliveryId) =>
          `No Receipt has been recorded for Delivery ${deliveryId}`,
        receipt: documentedReceipt,
        update: { ...documentedReceipt, receiptDateTime: collectionDateTime },
        // Records a Delivery of a new Movement, and its Receipt, returning
        // the Delivery's ID
        record: async (api) => {
          const movement = await api(`/${apiVersion}/movements`, {
            method: 'POST',
            body: minimalMovement
          })
          const delivery = await api(`/${apiVersion}/deliveries`, {
            method: 'POST',
            body: {
              movementIds: [movement.body.data.movementId],
              ...deliveryDetails
            }
          })
          const { deliveryId } = delivery.body.data
          await api(`/${apiVersion}/deliveries/${deliveryId}/receipt`, {
            method: 'POST',
            body: documentedReceipt
          })
          return deliveryId
        }
      },
      {
        name: 'an undocumented Receipt',
        entityType: 'undocumented-receipt',
        idParam: 'undocumentedReceiptId',
        endpoint: (undocumentedReceiptId) =>
          `/${apiVersion}/receipts/${undocumentedReceiptId}`,
        stored: (service, undocumentedReceiptId) =>
          version.undocumentedReceipts.findUndocumentedReceiptRecord(
            service.db,
            undocumentedReceiptId
          ),
        notRecognised: (undocumentedReceiptId) =>
          `Undocumented receipt ID not recognised: ${undocumentedReceiptId}`,
        // Removed, with nothing left to say it existed
        cancelledDetail: (undocumentedReceiptId) =>
          `Undocumented receipt ID not recognised: ${undocumentedReceiptId}`,
        receipt: undocumentedReceipt,
        // Its waste items' classification corrected
        update: {
          ...undocumentedReceipt,
          wasteItems: [
            {
              ...receiptWasteItems[0],
              classification: {
                ...receiptWasteItems[0].classification,
                wasteDescription: 'Mixed municipal waste, sorted'
              }
            }
          ]
        },
        // Records it, returning the ID it was given
        record: async (api) => {
          const { body } = await api(`/${apiVersion}/receipts`, {
            method: 'POST',
            body: undocumentedReceipt
          })
          return body.data.undocumentedReceiptId
        }
      }
    ]

    describe.each(kinds)('for $name', (kind) => {
      // Its history entries, oldest first
      const historyOf = (service, { _id }) =>
        version.history.findEntityHistory(service.db, kind.entityType, _id)
      const storedReceipt = (service, id) => kind.stored(service, id)

      test('returns the Receipt as it was recorded', async ({ api }) => {
        const deliveryId = await kind.record(api)

        const { status, body, headers } = await traced(api)(
          kind.endpoint(deliveryId)
        )

        expect(status).toEqual(HTTP_STATUS.OK)
        expectStandardHeaders(headers)
        expect(body).toEqual({
          data: kind.receipt,
          meta: {
            revision: 1,
            createdAt: expect.any(String),
            updatedAt: body.meta.createdAt
          }
        })
      })

      test('updates a Receipt, which is then returned as updated', async ({
        api,
        service
      }) => {
        const id = await kind.record(api)
        const call = traced(api)
        const endpoint = kind.endpoint(id)
        const recorded = await call(endpoint)

        const { status, body, headers } = await call(endpoint, {
          method: 'PUT',
          body: kind.update,
          headers: { 'x-reason': xReason }
        })

        expect(status).toEqual(HTTP_STATUS.OK)
        expectStandardHeaders(headers)
        expectResponseBodyHasCorrectShape({ body, shape: 'SUCCESS' })
        const updated = await call(endpoint)
        // The meta of what the update left, as its GET then gives it
        expect(body).toEqual({
          data: { [kind.idParam]: id },
          meta: updated.body.meta,
          validation: { warnings: [] }
        })
        expect(updated.body.data).toEqual(kind.update)
        expect(updated.body.meta).toMatchObject({
          revision: 2,
          createdAt: recorded.body.meta.createdAt
        })

        const [createdEntry, updatedEntry] = await historyOf(
          service,
          await storedReceipt(service, id)
        )
        expect(createdEntry).toMatchObject({ revision: 0, action: 'created' })
        expect(updatedEntry).toMatchObject({
          revision: 1,
          action: 'updated',
          reason: 'Receipt time corrected, dŵr gwastraff'
        })
        expect(await sentPayload(service, updatedEntry)).toEqual(kind.update)
      })

      test('rejects an update without an x-reason', async ({ api }) => {
        const deliveryId = await kind.record(api)
        const endpoint = kind.endpoint(deliveryId)
        const response = await traced(api)(endpoint, {
          method: 'PUT',
          body: kind.update
        })

        expectProblemResponse(response, {
          status: HTTP_STATUS.BAD_REQUEST,
          type: 'bad-request',
          instance: endpoint,
          shape: 'VALIDATION-ERROR'
        })
        expect(response.body.errors).toEqual([
          {
            errorType: 'NotProvided',
            message: "'x-reason' is required",
            pointer: '/x-reason'
          }
        ])
      })

      test('cancels a Receipt, which is then not found, as if none had been recorded, keeping its request and history', async ({
        api,
        service
      }) => {
        const deliveryId = await kind.record(api)
        const call = traced(api)
        const endpoint = kind.endpoint(deliveryId)
        const cancelled = await storedReceipt(service, deliveryId)

        const { status, body, headers } = await call(endpoint, {
          method: 'DELETE',
          headers: { 'x-reason': '%"Recorded twice by mistake"' }
        })

        expect(status).toEqual(HTTP_STATUS.NO_CONTENT)
        expectStandardHeaders(headers, { contentType: null })
        expect(body).toBeNull()

        for (const options of [
          {},
          {
            method: 'PUT',
            body: kind.update,
            headers: { 'x-reason': xReason }
          },
          { method: 'DELETE', headers: { 'x-reason': '%"Again"' } }
        ]) {
          const response = await call(endpoint, options)
          expectProblemResponse(response, {
            status: HTTP_STATUS.NOT_FOUND,
            type: 'not-found',
            instance: endpoint
          })
          expect(response.body.detail).toEqual(kind.cancelledDetail(deliveryId))
        }

        // It's removed, its history kept, with the request that cancelled it
        expect(await storedReceipt(service, deliveryId)).toBeNull()
        const cancelledEntry = (await historyOf(service, cancelled)).at(-1)
        expect(cancelledEntry).toMatchObject({
          revision: 1,
          action: 'cancelled',
          reason: 'Recorded twice by mistake'
        })
        expect(await sentPayload(service, cancelledEntry)).toBeNull()
      })

      test.for([
        ['GET', {}],
        ['PUT', { method: 'PUT' }],
        ['DELETE', { method: 'DELETE' }]
      ])(
        "%s treats another organisation's Receipt as not recognised",
        async ([, options], { api }) => {
          const deliveryId = await kind.record(api)
          const endpoint = kind.endpoint(deliveryId)
          const response = await traced(api)(endpoint, {
            ...options,
            ...(options.method === 'PUT' && { body: kind.update }),
            headers: { 'x-reason': xReason, ...otherOrganisation }
          })

          expectProblemResponse(response, {
            status: HTTP_STATUS.NOT_FOUND,
            type: 'not-found',
            instance: endpoint
          })
          expect(response.body.detail).toEqual(kind.notRecognised(deliveryId))
        }
      )

      test('treats the other kind of Receipt as not recognised', async ({
        api
      }) => {
        const otherKind = kinds.find((other) => other !== kind)
        const deliveryId = await otherKind.record(api)
        const endpoint = kind.endpoint(deliveryId)

        const response = await traced(api)(endpoint)

        expectProblemResponse(response, {
          status: HTTP_STATUS.NOT_FOUND,
          type: 'not-found',
          instance: endpoint
        })
        expect(response.body.detail).toEqual(kind.notRecognised(deliveryId))
      })
    })

    test('returns 404 for a Delivery with no Receipt recorded', async ({
      api,
      movementId
    }) => {
      const delivery = await api(`/${apiVersion}/deliveries`, {
        method: 'POST',
        body: { movementIds: [movementId], ...deliveryDetails }
      })
      const { deliveryId } = delivery.body.data
      const endpoint = `/${apiVersion}/deliveries/${deliveryId}/receipt`

      const response = await traced(api)(endpoint)

      expectProblemResponse(response, {
        status: HTTP_STATUS.NOT_FOUND,
        type: 'not-found',
        instance: endpoint
      })
      expect(response.body.detail).toEqual(
        `No Receipt has been recorded for Delivery ${deliveryId}`
      )
    })
  })
})
