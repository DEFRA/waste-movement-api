// Stores this version's data for tests as the routes would, through its data
// access objects, so it matches the DB schemas its collections are validated
// against.
import {
  forwardedClient,
  forwardedOrganisationId
} from '#test/data/organisation-headers.js'
import { randomUUID } from 'node:crypto'
import { recordRequest } from '#/common/data/record-request.js'
import { wasteItem } from '../schemas/test-helpers.js'
import { version } from '../index.js'

// Each seeded request has its own ID, as the requests collection's unique
// index needs. None of the routes it stands in for has path parameters.
const seededRequest = (orgId, path, payload) => ({
  requestId: `seeded-${randomUUID()}`,
  orgId,
  ...forwardedClient,
  method: 'POST',
  path,
  params: {},
  payload
})

/**
 * Stores a Movement for each ID, as `POST /movements` would: each with its
 * own request.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string[]} movementIds
 * @param {{ wasteItems?: object[], orgId?: string }} [options] - one
 * non-hazardous waste item by default
 */
export const storeMovements = (
  { db, mongoClient },
  movementIds,
  { wasteItems = [wasteItem], orgId = forwardedOrganisationId } = {}
) =>
  Promise.all(
    movementIds.map((movementId) => {
      const request = seededRequest(orgId, '/beta-3/movements', {
        wasteItems
      })

      return recordRequest(
        mongoClient,
        db,
        version.requests,
        request,
        (session) =>
          version.movements.createMovementRecord(
            db,
            {
              movementId,
              orgId,
              requestId: request.requestId,
              payload: request.payload
            },
            { session }
          )
      )
    })
  )

/**
 * Stores a Delivery: of the given Movements, as `POST /deliveries` would, or
 * of none, as for an undocumented Receipt, with its request.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId
 * @param {string[]} [movementIds]
 */
export const storeDelivery = (
  { db, mongoClient },
  deliveryId,
  movementIds = []
) => {
  const request = seededRequest(
    forwardedOrganisationId,
    movementIds.length === 0 ? '/beta-3/receipts' : '/beta-3/deliveries',
    movementIds.length === 0
      ? { reasonForNoDeliveryId: 'No delivery was recorded' }
      : { movementIds }
  )
  const envelope = { orgId: request.orgId, requestId: request.requestId }

  return recordRequest(mongoClient, db, version.requests, request, (session) =>
    movementIds.length === 0
      ? version.deliveries.createUndocumentedDeliveryRecord(
          db,
          { ...envelope, deliveryId, payload: request.payload },
          { session }
        )
      : version.deliveries.createDeliveryRecords(
          db,
          envelope,
          [{ deliveryId, movementIds, wasteType: 'NON_HAZARDOUS' }],
          { session }
        )
  )
}
