// Stores this version's data for tests as the routes would, through its data
// access objects, so it matches the DB schemas its collections are validated
// against.
import {
  forwardedClient,
  forwardedOrganisationId
} from '#test/data/organisation-headers.js'
import { randomUUID } from 'node:crypto'
import { fromPayload } from '#/common/data/payload.js'
import { recordRequest } from '#/common/data/record-request.js'
import {
  carrier,
  collectionDateTime,
  collectionSite,
  receiver,
  wasteItem
} from '../schemas/test-helpers.js'
import { version } from '../index.js'

// A whole, valid `POST /movements` body, for tests that read it back
export const movementPayload = {
  producer: { wasteSource: 'HOUSEHOLD' },
  collectionDateTime,
  collectionSite,
  intendedCarriers: [carrier],
  intendedReceivers: [receiver],
  wasteItems: [wasteItem]
}

// Each seeded request has its own ID, as the requests collection's unique
// index needs
const seededRequest = (
  orgId,
  path,
  payload,
  { method = 'POST', params = {} } = {}
) => ({
  requestId: `seeded-${randomUUID()}`,
  orgId,
  ...forwardedClient,
  method,
  path,
  params,
  payload
})

/**
 * Stores a Movement for each ID, as `POST /movements` would: each with its
 * own request.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string[]} movementIds
 * @param {{ wasteItems?: object[], payload?: object, orgId?: string }} [options] -
 * the body sent: `payload`, or else just `wasteItems`, one non-hazardous
 * waste item by default
 */
export const storeMovements = (
  { db, mongoClient },
  movementIds,
  {
    wasteItems = [wasteItem],
    payload = { wasteItems },
    orgId = forwardedOrganisationId
  } = {}
) =>
  Promise.all(
    movementIds.map((movementId) => {
      const request = seededRequest(orgId, '/beta-3/movements', payload)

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

// A change to a stored Movement, as `PUT` or `DELETE /movements/{movementId}`
// would make it: its request, and the change `write` makes under it
const changeMovement = (
  { db, mongoClient },
  movementId,
  { method, payload },
  write
) => {
  const request = seededRequest(
    forwardedOrganisationId,
    '/beta-3/movements/{movementId}',
    payload,
    { method, params: { movementId } }
  )

  return recordRequest(
    mongoClient,
    db,
    version.requests,
    request,
    async (session) =>
      write(
        await version.movements.getMovementRecord(db, movementId),
        request.requestId,
        { session }
      )
  )
}

/**
 * Updates a stored Movement, as `PUT /movements/{movementId}` would.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} movementId
 * @param {object} payload - the body sent
 * @returns {Promise<object>} the document as the update left it
 */
export const storeMovementUpdate = (server, movementId, payload) =>
  changeMovement(
    server,
    movementId,
    { method: 'PUT', payload },
    (current, requestId, options) =>
      version.movements.updateMovementRecord(
        server.db,
        current,
        { requestId, payload, reason: 'Weighed at the weighbridge' },
        options
      )
  )

/**
 * Stores a Movement and cancels it, as `POST /movements` and then
 * `DELETE /movements/{movementId}` would.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} movementId
 * @returns {Promise<object>} the document as the cancellation left it
 */
export const storeCancelledMovement = async (server, movementId) => {
  await storeMovements(server, [movementId])

  return changeMovement(
    server,
    movementId,
    { method: 'DELETE', payload: null },
    (current, requestId, options) =>
      version.movements.cancelMovementRecord(
        server.db,
        current,
        { requestId, reason: 'Movement booked twice by mistake.' },
        options
      )
  )
}

/**
 * A stored Movement as the routes see it: its document, the body of the
 * request that left it as it is, and its history, oldest first.
 *
 * @param {{ db: import('mongodb').Db }} server
 * @param {string} movementId
 * @returns {Promise<{ movement: object, body: unknown, history: object[] }>}
 */
export const readMovement = async ({ db }, movementId) => {
  const movement = await version.movements.getMovementRecord(db, movementId)
  const history = await version.history.findEntityHistory(
    db,
    'movement',
    movement._id
  )
  const { requestId } = history.find(
    ({ revision }) => revision === movement.revision
  )
  const request = await version.requests.findRequestRecord(db, requestId)

  return { movement, body: fromPayload(request.payload), history }
}
