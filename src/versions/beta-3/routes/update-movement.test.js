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
const traceId = 'update-trace-id-123'
const goodMovementId = '25HRA0B2'
const otherOrganisationId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
const reason = 'Weighed at the weighbridge'

const expectedTypeBase =
  'https://defra.github.io/digital-waste-tracking-api-site/preview/problems/'

// An update changing only what needs no reason
const correctedPayload = {
  ...movementPayload,
  collectionDateTime: '2026-01-16T10:00:00Z'
}

// A valid update to each part that needs a reason, with where it's reported
const withWasteItem = (item) => ({ ...movementPayload, wasteItems: [item] })
// Hazardous waste needs a consignment note
const hazardousPayload = {
  ...withWasteItem(hazardousWasteItem),
  consignmentNote
}
const reasonedChanges = [
  [
    'wasteItems:classification',
    withWasteItem({
      ...wasteItem,
      classification: {
        ...classification,
        wasteDescription: 'Mixed municipal waste, bagged'
      }
    }),
    '/wasteItems/0/classification'
  ],
  [
    'wasteItems:physicalDetails',
    withWasteItem({
      ...wasteItem,
      physicalDetails: { ...physicalDetails, containerCount: 5 }
    }),
    '/wasteItems/0/physicalDetails'
  ],
  [
    'supportingReferences',
    { ...movementPayload, supportingReferences: [supportingReference] },
    '/supportingReferences'
  ],
  [
    'specialHandlingRequirements',
    { ...movementPayload, specialHandlingRequirements: 'Keep upright' },
    '/specialHandlingRequirements'
  ],
  [
    'brokerOrDealer',
    {
      ...movementPayload,
      brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] }
    },
    '/brokerOrDealer'
  ]
]

const reasonRequired = (pointer) => ({
  errorType: 'NotProvided',
  message: "'x-reason' is required for a change to this item",
  pointer
})

const test = routeTest.extend({
  // Updates a Movement. Background: they are authenticated and have a valid
  // API Code.
  updateMovement: async ({ server }, use) => {
    await use(
      (
        payload,
        { movementId = goodMovementId, headers = forwardedHeaders } = {}
      ) =>
        server.inject({
          method: 'PUT',
          url: `/${apiVersion}/movements/${movementId}`,
          payload,
          headers: {
            'x-cdp-request-id': traceId,
            Authorization: `Basic ${requestBasicAuthTest1}`,
            ...headers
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

  // Expects the Movement to be updated to revision 1 with the payload
  expectUpdated: async ({ updateMovement, readBack }, use) => {
    await use(async (payload, headers = forwardedHeaders) => {
      const { statusCode, result } = await updateMovement(payload, {
        headers
      })

      expect(statusCode).toEqual(HTTP_STATUS.OK)
      expect(result).toEqual({
        data: { movementId: goodMovementId, revision: 1 },
        validation: { warnings: [] }
      })
      const movement = await readBack()
      expect(fromPayload(movement.payload)).toEqual(payload)
      return movement
    })
  },

  // Expects the Movement not to be updated, with these errors
  expectNotUpdated: async ({ server, updateMovement, readBack }, use) => {
    await use(async (payload, errors, headers = forwardedHeaders) => {
      const { statusCode, result } = await updateMovement(payload, {
        headers
      })

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(errors)
      const movement = await readBack()
      expect(movement.revision).toBe(0)
      expect(fromPayload(movement.payload)).toEqual(movementPayload)
      expect(
        await movementService.findMovementHistory(server.db, goodMovementId)
      ).toEqual([])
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
  test.beforeEach(async ({ server }) => {
    await server.db.collection(collectionName('movements')).deleteMany({})
    await server.db
      .collection(collectionName('movement-history'))
      .deleteMany({})
  })

  describe('Feature: Reporting an update to a Movement', () => {
    describe('Scenario: A Movement is updated', () => {
      test('updates the Movement with valid details, keeping the version it replaced', async ({
        server,
        storedMovement,
        expectUpdated
      }) => {
        const movement = await expectUpdated(correctedPayload, {
          ...organisationHeaders,
          ...clientHeaders,
          'x-dwt-client-id': 'updating-client',
          'x-dwt-client-name': encodeURIComponent('Updating Systems Ltd')
        })

        expect(movement).toMatchObject({
          revision: 1,
          payloadHash: hashPayload(correctedPayload),
          reasonForChange: null,
          // The update's, not the creator's
          requestId: traceId,
          clientId: 'updating-client',
          clientName: 'Updating Systems Ltd',
          orgId: storedMovement.orgId,
          createdAt: storedMovement.createdAt
        })
        expect(movement.updatedAt.getTime()).toBeGreaterThanOrEqual(
          storedMovement.updatedAt.getTime()
        )
        expect(
          await movementService.findMovementHistory(server.db, goodMovementId)
        ).toEqual([{ ...storedMovement, _id: expect.anything() }])
      })

      test('works out again whether it is hazardous', async ({
        storedMovement,
        expectUpdated
      }) => {
        expect(storedMovement.isHazardous).toBe(false)

        const movement = await expectUpdated(hazardousPayload, {
          ...forwardedHeaders,
          'x-reason': reason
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
        expectNotRecognised,
        readBack
      }) => {
        await storeMovements(server.db, [goodMovementId], {
          payload: movementPayload,
          orgId: otherOrganisationId
        })

        await expectNotRecognised()

        expect((await readBack()).revision).toBe(0)
      })
    })

    describe('Scenario Outline: A Movement is updated successfully when x-reason is applied correctly', () => {
      test.for(reasonedChanges)(
        'updates the Movement with valid %s when x-reason is provided',
        async ([, payload], { storedMovement, expectUpdated }) => {
          const movement = await expectUpdated(payload, {
            ...forwardedHeaders,
            'x-reason': reason
          })

          expect(movement.reasonForChange).toEqual(reason)
        }
      )
    })

    describe("Scenario Outline: A Movement isn't updated when x-reason is applied incorrectly", () => {
      test.for(reasonedChanges)(
        'rejects valid %s when x-reason is not provided, saying it is required for the item',
        async ([, payload, pointer], { storedMovement, expectNotUpdated }) => {
          await expectNotUpdated(payload, [reasonRequired(pointer)])
        }
      )

      test('reports every item changed that needs a reason', async ({
        storedMovement,
        expectNotUpdated
      }) => {
        await expectNotUpdated(
          {
            ...hazardousPayload,
            specialHandlingRequirements: 'Keep upright'
          },
          [
            reasonRequired('/wasteItems/0/classification'),
            reasonRequired('/specialHandlingRequirements')
          ]
        )
      })

      test.for([
        ['blank', '  ', "'x-reason' must not be blank"],
        [
          'too long',
          'a'.repeat(5001),
          "'x-reason' must NOT have more than 5000 characters"
        ]
      ])(
        'rejects an x-reason that is %s',
        async ([, value, message], { storedMovement, expectNotUpdated }) => {
          await expectNotUpdated(
            reasonedChanges[0][1],
            [expect.objectContaining({ message, pointer: '/x-reason' })],
            { ...forwardedHeaders, 'x-reason': value }
          )
        }
      )
    })

    describe("Scenario: A cancelled Movement isn't updated", () => {
      test('returns a 410, saying the Movement has been cancelled', async ({
        server,
        updateMovement,
        readBack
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
        expect(await readBack()).toEqual(cancelled)
      })
    })
  })

  test('changes nothing, keeping its version, when the same data is sent again', async ({
    server,
    storedMovement,
    updateMovement,
    readBack
  }) => {
    // The same request with its keys in another order, as a retry might be
    const reordered = Object.fromEntries(
      Object.entries(movementPayload).reverse()
    )

    const { statusCode, result } = await updateMovement(reordered)

    expect(statusCode).toEqual(HTTP_STATUS.OK)
    expect(result).toEqual({
      data: { movementId: goodMovementId, revision: 0 },
      validation: { warnings: [] }
    })
    expect(await readBack()).toEqual(storedMovement)
    expect(
      await movementService.findMovementHistory(server.db, goodMovementId)
    ).toEqual([])
  })

  test('returns a 409 when another request changed the Movement at the same time', async ({
    storedMovement,
    updateMovement
  }) => {
    vi.spyOn(movementService, 'updateMovementRecord').mockRejectedValue(
      new ConcurrentChangeError(goodMovementId)
    )

    const { statusCode, result } = await updateMovement(correctedPayload)

    expect(statusCode).toEqual(HTTP_STATUS.CONFLICT)
    expect(result).toMatchObject({
      title: 'Conflict',
      detail: expect.stringContaining('changed by another request')
    })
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
    storedMovement,
    updateMovement,
    readBack
  }) => {
    const { statusCode } = await updateMovement(correctedPayload, {
      headers: { 'x-dwt-organisation-id': storedMovement.orgId }
    })

    expect(statusCode).toEqual(HTTP_STATUS.INTERNAL_SERVER_ERROR)
    expect(await readBack()).toEqual(storedMovement)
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
    breakNextResponse(server, (body) => ({ ...body, data: 'not-an-object' }))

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
      headers: forwardedHeaders
    })

    expect(statusCode).toEqual(HTTP_STATUS.UNAUTHORIZED)
  })
})
