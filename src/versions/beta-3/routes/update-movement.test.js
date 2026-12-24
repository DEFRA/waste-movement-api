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
  brokerOrDealerEntry,
  classification,
  consignmentNote,
  hazardousWasteItem,
  physicalDetails,
  supportingReference,
  wasteItem
} from '../schemas/test-helpers.js'
import {
  metaOf,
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
const traceId = 'update-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
// As sent, an RFC 9651 Display String, and as stored, decoded
const xReason = '%"Weighed at the weighbridge, d%c5%b5r gwastraff"'
const reason = 'Weighed at the weighbridge, dŵr gwastraff'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

const correctedPayload = {
  ...movementPayload,
  collectionDateTime: '2026-01-16T10:00:00Z'
}

// A valid update to each part the scenario outlines name
const withWasteItem = (item) => ({ ...movementPayload, wasteItems: [item] })
const changes = [
  [
    'wasteItems:classification',
    withWasteItem({
      ...wasteItem,
      classification: {
        ...classification,
        wasteDescription: 'Mixed municipal waste, bagged'
      }
    })
  ],
  [
    'wasteItems:physicalDetails',
    withWasteItem({
      ...wasteItem,
      physicalDetails: { ...physicalDetails, containerCount: 5 }
    })
  ],
  [
    'supportingReferences',
    { ...movementPayload, supportingReferences: [supportingReference] }
  ],
  [
    'specialHandlingRequirements',
    { ...movementPayload, specialHandlingRequirements: 'Keep upright' }
  ],
  [
    'brokerOrDealer',
    {
      ...movementPayload,
      brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] }
    }
  ]
]

const reasonError = (message, errorType) => [
  { errorType, message, pointer: '/x-reason' }
]

const test = routeTest.extend({
  // Updates a Movement. Background: they are authenticated and have a valid
  // API Code. The reason goes in `x-reason`, left out when it's null.
  updateMovement: async ({ server }, use) => {
    await use(
      (
        payload,
        {
          movementId = goodMovementId,
          reason = xReason,
          headers = forwardedHeaders
        } = {}
      ) =>
        server.inject({
          method: 'PUT',
          url: `/${apiVersion}/movements/${movementId}`,
          payload,
          headers: {
            'x-cdp-request-id': traceId,
            Authorization: `Basic ${requestBasicAuthTest1}`,
            ...headers,
            ...(reason === null ? {} : { 'x-reason': reason })
          }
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

  // Expects the Movement to be updated to its next revision with the payload
  expectUpdated: async ({ server, updateMovement }, use) => {
    await use(async (payload, options) => {
      const { statusCode, result, headers } = await updateMovement(
        payload,
        options
      )

      expect(statusCode).toEqual(HTTP_STATUS.OK)
      expect(headers['x-request-id']).toEqual(traceId)
      const stored = await readMovement(server, goodMovementId)
      expect(result).toEqual({
        data: { movementId: goodMovementId },
        meta: metaOf(stored.movement),
        validation: { warnings: [] }
      })
      expect(stored.movement.revision).toBe(1)
      expect(stored.body).toEqual(payload)
      return stored
    })
  },

  // Expects the Movement not to be updated, with these errors
  expectNotUpdated: async ({ server, updateMovement }, use) => {
    await use(async (payload, errors, options) => {
      const before = await readMovement(server, goodMovementId)

      const { statusCode, result } = await updateMovement(payload, options)

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(errors)
      expect(await readMovement(server, goodMovementId)).toEqual(before)
    })
  },

  // Expects the Movement not to be updated, as one not recognised
  expectNotRecognised: async ({ updateMovement }, use) => {
    await use(async (movementId = goodMovementId) => {
      const updateSpy = vi.spyOn(movementService, 'updateMovementRecord')

      const { statusCode, result } = await updateMovement(correctedPayload, {
        movementId
      })

      expect(statusCode).toEqual(HTTP_STATUS.NOT_FOUND)
      expect(result).toEqual({
        type: `${expectedTypeBase}not-found`,
        title: 'Not Found',
        detail: `Movement ID not recognised: ${movementId}`,
        instance: `/${apiVersion}/movements/${movementId}`,
        requestId: traceId
      })
      expect(updateSpy).toHaveBeenCalledTimes(0)
    })
  }
})

describe(`update movement Route Tests version: ${apiVersion}`, () => {
  // Before and after, so no other file finds its Movements
  const clearMovements = ({ server }) =>
    Promise.all(
      ['movements', 'requests', 'history'].map((name) =>
        server.db.collection(collectionName(name)).deleteMany({})
      )
    )
  test.beforeEach(clearMovements)
  test.afterEach(clearMovements)

  describe('Feature: Reporting an update to a Movement', () => {
    describe('Scenario: A Movement is updated', () => {
      test('updates the Movement with valid details, recording who updated it and why', async ({
        server,
        storedMovement,
        expectUpdated
      }) => {
        const { movement, history } = await expectUpdated(correctedPayload, {
          headers: {
            ...organisationHeaders,
            ...clientHeaders,
            'x-dwt-client-id': 'updating-client',
            'x-dwt-client-name': encodeURIComponent('Updating Systems Ltd')
          }
        })

        expect(movement).toEqual({
          ...storedMovement.movement,
          revision: 1,
          updatedAt: expect.any(Date)
        })
        expect(history).toEqual([
          storedMovement.history[0],
          expect.objectContaining({
            revision: 1,
            action: 'updated',
            requestId: traceId,
            reason,
            createdAt: movement.updatedAt
          })
        ])
        expect(
          await version.requests.findRequestRecord(server.db, traceId)
        ).toMatchObject({
          orgId: storedMovement.movement.orgId,
          clientId: 'updating-client',
          clientName: 'Updating Systems Ltd',
          method: 'PUT',
          path: `/${apiVersion}/movements/{movementId}`,
          params: { movementId: goodMovementId },
          payloadHash: hashPayload(correctedPayload)
        })
      })

      test('works out again whether it is hazardous', async ({
        storedMovement,
        expectUpdated
      }) => {
        expect(storedMovement.movement.isHazardous).toBe(false)

        const { movement } = await expectUpdated({
          ...withWasteItem(hazardousWasteItem),
          // Hazardous waste needs one
          consignmentNote
        })

        expect(movement.isHazardous).toBe(true)
      })
    })

    describe("Scenario: A Movement isn't updated when a detail is invalid", () => {
      test('rejects the update, reporting each invalid field', async ({
        storedMovement,
        expectNotUpdated
      }) => {
        const { producer, ...withoutProducer } = correctedPayload

        await expectNotUpdated(
          { ...withoutProducer, collectionDateTime: 'not-a-date' },
          [
            expect.objectContaining({
              errorType: 'NotProvided',
              pointer: '/producer'
            }),
            expect.objectContaining({ pointer: '/collectionDateTime' })
          ]
        )
      })

      test('rejects an invalid detail before looking up the Movement', async ({
        updateMovement
      }) => {
        const getMovementRecordSpy = vi.spyOn(
          movementService,
          'getMovementRecord'
        )

        const { statusCode } = await updateMovement({
          ...correctedPayload,
          apiCode: 'not allowed'
        })

        expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
        expect(getMovementRecordSpy).toHaveBeenCalledTimes(0)
      })
    })

    describe("Scenario: A Movement isn't updated when it is not recognised", () => {
      test('rejects an update to a Movement ID that has not been issued', async ({
        expectNotRecognised
      }) => {
        await expectNotRecognised('25HRA0B9')
      })

      test("rejects an update to another organisation's Movement, in the same way", async ({
        server,
        expectNotRecognised
      }) => {
        await storeMovements(server, [goodMovementId], {
          payload: movementPayload,
          orgId: otherOrganisationId
        })

        await expectNotRecognised()

        expect(
          (await readMovement(server, goodMovementId)).movement.revision
        ).toBe(0)
      })
    })

    describe('Scenario Outline: A Movement is updated successfully when x-reason is applied correctly', () => {
      test.for(changes)(
        'updates the Movement with valid %s when x-reason is provided',
        async ([, payload], { storedMovement, expectUpdated }) => {
          const { history } = await expectUpdated(payload)

          expect(history.at(-1).reason).toEqual(reason)
        }
      )
    })

    describe("Scenario Outline: A Movement isn't updated when x-reason is applied incorrectly", () => {
      test.for(changes)(
        'rejects valid %s when x-reason is not provided, saying it is required',
        async ([, payload], { storedMovement, expectNotUpdated }) => {
          await expectNotUpdated(
            payload,
            reasonError("'x-reason' is required", 'NotProvided'),
            { reason: null }
          )
        }
      )

      test('requires x-reason for any change', async ({
        storedMovement,
        expectNotUpdated
      }) => {
        await expectNotUpdated(
          correctedPayload,
          reasonError("'x-reason' is required", 'NotProvided'),
          { reason: null }
        )
      })

      test.for([
        ['not a Display String', 'Weighed at the weighbridge', 'InvalidFormat'],
        ['blank', '%"   "', 'InvalidValue'],
        ['too long', `%"${'a'.repeat(281)}"`, 'OutOfRange']
      ])(
        'rejects an x-reason that is %s',
        async ([, value, errorType], { storedMovement, expectNotUpdated }) => {
          await expectNotUpdated(
            changes[0][1],
            [expect.objectContaining({ errorType, pointer: '/x-reason' })],
            { reason: value }
          )
        }
      )
    })

    describe("Scenario: A cancelled Movement isn't updated", () => {
      test('returns a 410, saying the Movement has been cancelled', async ({
        server,
        updateMovement
      }) => {
        const cancelled = await storeCancelledMovement(server, goodMovementId)

        const { statusCode, result } = await updateMovement(correctedPayload)

        expect(statusCode).toEqual(HTTP_STATUS_GONE)
        expect(result).toEqual({
          type: `${expectedTypeBase}gone`,
          title: 'Gone',
          detail: `Movement ${goodMovementId} has been cancelled, so it can't be updated`,
          instance: `/${apiVersion}/movements/${goodMovementId}`,
          requestId: traceId
        })
        expect(
          await movementService.getMovementRecord(server.db, goodMovementId)
        ).toEqual(cancelled)
      })
    })
  })

  test('changes nothing, keeping its revision, when the same data is sent again', async ({
    server,
    storedMovement,
    updateMovement
  }) => {
    // The same request with its keys in another order, as a retry might be
    const reordered = Object.fromEntries(
      Object.entries(movementPayload).reverse()
    )

    const { statusCode, result } = await updateMovement(reordered)

    expect(statusCode).toEqual(HTTP_STATUS.OK)
    expect(result).toEqual({
      data: { movementId: goodMovementId },
      meta: metaOf(storedMovement.movement),
      validation: { warnings: [] }
    })
    expect(await readMovement(server, goodMovementId)).toEqual(storedMovement)
    expect(
      await version.requests.findRequestRecord(server.db, traceId)
    ).toBeNull()
  })

  test('returns a 409, storing nothing, when another request changed the Movement at the same time', async ({
    server,
    storedMovement,
    updateMovement
  }) => {
    vi.spyOn(movementService, 'updateMovementRecord').mockRejectedValue(
      new ConcurrentChangeError()
    )

    const { statusCode, result } = await updateMovement(correctedPayload)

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
    storedMovement,
    updateMovement
  }) => {
    vi.spyOn(movementService, 'updateMovementRecord').mockRejectedValue(
      new Error('Database connection failed')
    )

    const { statusCode } = await updateMovement(correctedPayload)

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('is a 500, changing nothing, when no software provider was forwarded', async ({
    server,
    storedMovement,
    updateMovement
  }) => {
    const { statusCode } = await updateMovement(correctedPayload, {
      headers: organisationHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    expect(await readMovement(server, goodMovementId)).toEqual(storedMovement)
  })

  test('rejects when no organisation was forwarded (unknown or disabled API code)', async ({
    storedMovement,
    updateMovement
  }) => {
    const { statusCode, result } = await updateMovement(correctedPayload, {
      headers: {}
    })

    expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
    expect(result.detail).toEqual('the API Code supplied is invalid')
  })

  test('returns a 500 when the response body does not match the response schema', async ({
    server,
    storedMovement,
    updateMovement
  }) => {
    breakNextResponse(server, (body) => ({ ...body, data: 'not-null' }))

    const { statusCode } = await updateMovement(correctedPayload)

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
  })

  test('should return 401 when request is unauthenticated', async ({
    server
  }) => {
    const { statusCode } = await server.inject({
      method: 'PUT',
      url: `/${apiVersion}/movements/${goodMovementId}`,
      payload: correctedPayload,
      headers: { ...forwardedHeaders, 'x-reason': xReason }
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })

  test('stores the body as sent', async ({
    server,
    storedMovement,
    expectUpdated
  }) => {
    await expectUpdated(correctedPayload)

    const { payload } = await version.requests.findRequestRecord(
      server.db,
      traceId
    )
    expect(fromPayload(payload)).toEqual(correctedPayload)
  })
})
