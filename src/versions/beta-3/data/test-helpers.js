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
  physicalDetails,
  receiptDateTime,
  receiver,
  treatment,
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

// A whole, valid `POST /movements/{movementId}/collection` body, for tests
// that read it back
export const collectionPayload = {
  carrier,
  collectionDateTime,
  collectionSite,
  isDutyOfCareConfirmed: true
}

const collectionPath = '/beta-3/movements/{movementId}/collection'

// A whole, valid `POST /deliveries/{deliveryId}/receipt` body, for tests that
// read it back
export const receiptPayload = {
  receiptDateTime,
  carrier,
  receiver,
  physicalDetails,
  treatments: [treatment]
}

// A whole, valid `POST /receipts` body, for tests that read it back
export const receiptUndocumentedPayload = {
  reasonForNoDeliveryId: 'No delivery was recorded prior to receipt.',
  receiptDateTime,
  carrier,
  receiver,
  wasteItems: [{ ...wasteItem, treatments: [treatment] }]
}

// The path a Receipt's `PUT` and `DELETE` are stored with, by its kind
const receiptPath = (undocumented) =>
  undocumented
    ? '/beta-3/receipts/{deliveryId}'
    : '/beta-3/deliveries/{deliveryId}/receipt'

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
 * @param {{ orgId?: string }} [options] - the organisation recording it
 */
export const storeDelivery = (
  { db, mongoClient },
  deliveryId,
  movementIds = [],
  { orgId = forwardedOrganisationId } = {}
) => {
  const request = seededRequest(
    orgId,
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

/**
 * Stores a Movement's Collection, as `POST /movements/{movementId}/collection`
 * would, with its request. The Movement isn't needed: store it apart.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} movementId
 * @param {{ payload?: object, orgId?: string }} [options] - the body sent,
 * collectionPayload by default, and the organisation recording it
 * @returns {Promise<object>} the stored document
 */
export const storeCollection = (
  { db, mongoClient },
  movementId,
  { payload = collectionPayload, orgId = forwardedOrganisationId } = {}
) => {
  const request = seededRequest(orgId, collectionPath, payload, {
    params: { movementId }
  })

  return recordRequest(mongoClient, db, version.requests, request, (session) =>
    version.collections.createCollectionRecord(
      db,
      { movementId, orgId, requestId: request.requestId },
      { session }
    )
  )
}

// A change to a stored Collection, as `PUT` or
// `DELETE /movements/{movementId}/collection` would make it: its request, and
// the change `write` makes under it
const changeCollection = (
  { db, mongoClient },
  movementId,
  { method, payload },
  write
) => {
  const request = seededRequest(
    forwardedOrganisationId,
    collectionPath,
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
        await version.collections.findCollectionRecord(db, movementId),
        request.requestId,
        { session }
      )
  )
}

/**
 * Corrects a stored Collection, as `PUT /movements/{movementId}/collection`
 * would.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} movementId
 * @param {object} payload - the body sent
 * @returns {Promise<object>} the document as the update left it
 */
export const storeCollectionUpdate = (server, movementId, payload) =>
  changeCollection(
    server,
    movementId,
    { method: 'PUT', payload },
    (current, requestId, options) =>
      version.collections.updateCollectionRecord(
        server.db,
        current,
        { requestId, reason: 'Carrier details corrected' },
        options
      )
  )

/**
 * Cancels a stored Collection, as `DELETE /movements/{movementId}/collection`
 * would, removing it.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} movementId
 * @returns {Promise<object>} its last revision, as the cancellation left it
 */
export const storeCollectionCancellation = (server, movementId) =>
  changeCollection(
    server,
    movementId,
    { method: 'DELETE', payload: null },
    (current, requestId, options) =>
      version.collections.cancelCollectionRecord(
        server.db,
        current,
        { requestId, reason: 'Collection recorded by mistake.' },
        options
      )
  )

/**
 * A stored Collection as the routes see it: its document, the body of the
 * request that left it as it is, and its history, oldest first.
 *
 * @param {{ db: import('mongodb').Db }} server
 * @param {string} movementId
 * @returns {Promise<{ collection: object, body: unknown, history: object[] }>}
 */
export const readCollection = async ({ db }, movementId) => {
  const collection = await version.collections.findCollectionRecord(
    db,
    movementId
  )
  const history = await version.history.findEntityHistory(
    db,
    'collection',
    collection._id
  )
  const { requestId } = history.find(
    ({ revision }) => revision === collection.revision
  )
  const request = await version.requests.findRequestRecord(db, requestId)

  return { collection, body: fromPayload(request.payload), history }
}

/**
 * Stores a Delivery's Receipt, as `POST /deliveries/{deliveryId}/receipt`
 * would, with its request. The Delivery isn't needed: store it apart, with
 * storeDelivery.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId
 * @param {{ payload?: object, orgId?: string }} [options] - the body sent,
 * receiptPayload by default, and the organisation recording it
 * @returns {Promise<object>} the stored document
 */
export const storeReceipt = (
  { db, mongoClient },
  deliveryId,
  { payload = receiptPayload, orgId = forwardedOrganisationId } = {}
) => {
  const request = seededRequest(
    orgId,
    '/beta-3/deliveries/{deliveryId}/receipt',
    payload,
    { params: { deliveryId } }
  )

  return recordRequest(mongoClient, db, version.requests, request, (session) =>
    version.receipts.createReceiptRecord(
      db,
      { deliveryId, orgId, requestId: request.requestId },
      { session }
    )
  )
}

/**
 * Stores an undocumented Receipt, as `POST /receipts` would: its empty
 * Delivery and the Receipt, under one request.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId - the ID `POST /receipts` would have minted
 * @param {{ payload?: object, orgId?: string }} [options] - the body sent,
 * receiptUndocumentedPayload by default, and the organisation recording it
 * @returns {Promise<object>} the stored Receipt
 */
export const storeUndocumentedReceipt = (
  { db, mongoClient },
  deliveryId,
  { payload = receiptUndocumentedPayload, orgId = forwardedOrganisationId } = {}
) => {
  const request = seededRequest(orgId, '/beta-3/receipts', payload)
  const envelope = { orgId, requestId: request.requestId }

  return recordRequest(
    mongoClient,
    db,
    version.requests,
    request,
    async (session) => {
      await version.deliveries.createUndocumentedDeliveryRecord(
        db,
        { ...envelope, deliveryId, payload },
        { session }
      )
      return version.receipts.createReceiptRecord(
        db,
        { ...envelope, deliveryId },
        { session }
      )
    }
  )
}

// A change to a stored Receipt, as its `PUT` or `DELETE` would make it: its
// request, and the change `write` makes under it
const changeReceipt = (
  { db, mongoClient },
  deliveryId,
  { method, payload, undocumented },
  write
) => {
  const request = seededRequest(
    forwardedOrganisationId,
    receiptPath(undocumented),
    payload,
    { method, params: { deliveryId } }
  )

  return recordRequest(
    mongoClient,
    db,
    version.requests,
    request,
    async (session) =>
      write(
        await version.receipts.findReceiptRecord(db, deliveryId),
        request.requestId,
        { session }
      )
  )
}

/**
 * Corrects a stored Receipt, as its `PUT` would.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId
 * @param {object} payload - the body sent
 * @param {{ undocumented?: boolean }} [kind] - an undocumented Receipt's, at
 * `PUT /receipts/{deliveryId}`
 * @returns {Promise<object>} the document as the update left it
 */
export const storeReceiptUpdate = (
  server,
  deliveryId,
  payload,
  { undocumented = false } = {}
) =>
  changeReceipt(
    server,
    deliveryId,
    { method: 'PUT', payload, undocumented },
    (current, requestId, options) =>
      version.receipts.updateReceiptRecord(
        server.db,
        current,
        { requestId, reason: 'Receipt time corrected' },
        options
      )
  )

/**
 * Cancels a stored Receipt, as its `DELETE` would, removing it.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId
 * @param {{ undocumented?: boolean }} [kind] - an undocumented Receipt's, at
 * `DELETE /receipts/{deliveryId}`
 * @returns {Promise<object>} its last revision, as the cancellation left it
 */
export const storeReceiptCancellation = (
  server,
  deliveryId,
  { undocumented = false } = {}
) =>
  changeReceipt(
    server,
    deliveryId,
    { method: 'DELETE', payload: null, undocumented },
    (current, requestId, options) =>
      version.receipts.cancelReceiptRecord(
        server.db,
        current,
        { requestId, reason: 'Receipt recorded by mistake.' },
        options
      )
  )

/**
 * A stored Receipt as the routes see it: its document, the body of the
 * request that left it as it is, and its history, oldest first.
 *
 * @param {{ db: import('mongodb').Db }} server
 * @param {string} deliveryId
 * @returns {Promise<{ receipt: object, body: unknown, history: object[] }>}
 */
export const readReceipt = async ({ db }, deliveryId) => {
  const receipt = await version.receipts.findReceiptRecord(db, deliveryId)
  const history = await version.history.findEntityHistory(
    db,
    'receipt',
    receipt._id
  )
  const { requestId } = history.find(
    ({ revision }) => revision === receipt.revision
  )
  const request = await version.requests.findRequestRecord(db, requestId)

  return { receipt, body: fromPayload(request.payload), history }
}

/**
 * The two kinds of Receipt, for route tests that run each scenario for both:
 * one recorded against a Delivery of a Movement, and an undocumented one,
 * recorded with `POST /receipts` against the empty Delivery it creates.
 */
export const receiptKinds = [
  {
    name: 'a Receipt recorded against a Delivery',
    undocumented: false,
    url: (deliveryId) => `/beta-3/deliveries/${deliveryId}/receipt`,
    path: '/beta-3/deliveries/{deliveryId}/receipt',
    payload: receiptPayload,
    corrected: { ...receiptPayload, receiptDateTime: '2026-01-15T15:00:00Z' },
    // Given they have recorded a Receipt, against their Delivery
    store: async (server, deliveryId, options) => {
      await storeDelivery(server, deliveryId, ['25HRA0B2'])
      return storeReceipt(server, deliveryId, options)
    }
  },
  {
    name: 'an undocumented Receipt',
    undocumented: true,
    url: (deliveryId) => `/beta-3/receipts/${deliveryId}`,
    path: '/beta-3/receipts/{deliveryId}',
    payload: receiptUndocumentedPayload,
    // Its waste items' classification corrected
    corrected: {
      ...receiptUndocumentedPayload,
      wasteItems: [
        {
          ...wasteItem,
          classification: {
            ...wasteItem.classification,
            wasteDescription: 'Mixed municipal waste, sorted'
          },
          treatments: [treatment]
        }
      ]
    },
    // Given they have recorded an undocumented Receipt
    store: (server, deliveryId, options) =>
      storeUndocumentedReceipt(server, deliveryId, options)
  }
]
