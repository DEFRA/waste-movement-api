// Stores this version's data for tests as the routes would, through its data
// access objects, so it matches the DB schemas its collections are validated
// against.
import {
  forwardedClient,
  forwardedOrganisationId
} from '#test/data/organisation-headers.js'
import { randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import { fromPayload } from '#/common/data/payload.js'
import { recordRequest } from '#/common/data/record-request.js'
import {
  carrier,
  collectionDateTime,
  collectionSite,
  deliveryDateTime,
  physicalDetails,
  receiptDateTime,
  receiver,
  treatment,
  wasteItem
} from '../schemas/test-helpers.js'
import { version } from '../index.js'

/**
 * The `meta` a response gives for a stored document: its revision counted
 * from 1, and its times as ISO strings.
 *
 * @param {{ revision: number, createdAt: Date, updatedAt: Date }} document
 */
export const metaOf = ({ revision, createdAt, updatedAt }) => ({
  revision: revision + 1,
  createdAt: createdAt.toISOString(),
  updatedAt: updatedAt.toISOString()
})

/**
 * The `meta` a `POST` gives for what it recorded: its first revision, at
 * whatever time it was stored.
 */
export const createdMeta = () => ({
  revision: 1,
  createdAt: expect.any(String),
  updatedAt: expect.any(String)
})

/**
 * The fields every stored document has, with `fields`: for a spy on a data
 * access object's create to resolve with, so its route can give its `meta`.
 *
 * @param {object} [fields]
 */
export const storedDocument = (fields = {}) => {
  const now = new Date('2026-01-15T09:31:02.418Z')
  return { revision: 0, createdAt: now, updatedAt: now, ...fields }
}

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
export const undocumentedReceiptPayload = {
  reasonForNoDeliveryId: 'No delivery was recorded prior to receipt.',
  receiptDateTime,
  carrier,
  receiver,
  wasteItems: [{ ...wasteItem, treatments: [treatment] }]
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
 * Stores a Delivery of the given Movements, as `POST /deliveries` would,
 * with its request.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId
 * @param {string[]} [movementIds] - at least one, as `POST /deliveries`
 * needs: one Movement by default
 * @param {{ orgId?: string, payload?: object, wasteType?: string }} [options] -
 * the organisation recording it, the body sent (`movementIds` and a
 * `deliveryDateTime` by default) and the Delivery's waste type
 * @returns {Promise<object>} the stored document
 */
export const storeDelivery = (
  { db, mongoClient },
  deliveryId,
  movementIds = ['25HRA0B2'],
  {
    orgId = forwardedOrganisationId,
    payload = { movementIds, deliveryDateTime },
    wasteType = 'NON_HAZARDOUS'
  } = {}
) => {
  const request = seededRequest(orgId, '/beta-3/deliveries', payload)
  const envelope = { orgId: request.orgId, requestId: request.requestId }

  return recordRequest(mongoClient, db, version.requests, request, (session) =>
    version.deliveries.createDeliveryRecord(
      db,
      envelope,
      { deliveryId, movementIds, wasteType },
      { session }
    )
  )
}

/**
 * Stores a Delivery and cancels it, as `POST /deliveries` and then
 * `DELETE /deliveries/{deliveryId}` would.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId
 * @param {string[]} [movementIds]
 * @param {{ orgId?: string }} [options] - the organisation recording it
 * @returns {Promise<object>} the document as the cancellation left it
 */
export const storeCancelledDelivery = async (
  server,
  deliveryId,
  movementIds,
  { orgId = forwardedOrganisationId } = {}
) => {
  const stored = await storeDelivery(server, deliveryId, movementIds, {
    orgId
  })
  const request = seededRequest(
    orgId,
    '/beta-3/deliveries/{deliveryId}',
    null,
    { method: 'DELETE', params: { deliveryId } }
  )

  return recordRequest(
    server.mongoClient,
    server.db,
    version.requests,
    request,
    (session) =>
      version.deliveries.cancelDeliveryRecord(
        server.db,
        stored,
        {
          requestId: request.requestId,
          reason: 'Delivered to the wrong site.'
        },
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
 * @param {{ payload?: object }} [options] - the body it was created with, as
 * for storeMovements
 * @returns {Promise<object>} the document as the cancellation left it
 */
export const storeCancelledMovement = async (server, movementId, options) => {
  await storeMovements(server, [movementId], options)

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
 * Stores an undocumented Receipt, as `POST /receipts` would, with its request.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} undocumentedReceiptId - the ID `POST /receipts` would have
 * minted
 * @param {{ payload?: object, orgId?: string }} [options] - the body sent,
 * undocumentedReceiptPayload by default, and the organisation recording it
 * @returns {Promise<object>} the stored document
 */
export const storeUndocumentedReceipt = (
  { db, mongoClient },
  undocumentedReceiptId,
  { payload = undocumentedReceiptPayload, orgId = forwardedOrganisationId } = {}
) => {
  const request = seededRequest(orgId, '/beta-3/receipts', payload)

  return recordRequest(mongoClient, db, version.requests, request, (session) =>
    version.undocumentedReceipts.createUndocumentedReceiptRecord(
      db,
      { undocumentedReceiptId, orgId, requestId: request.requestId },
      { session }
    )
  )
}

// A change to a stored Receipt of either kind, as its `PUT` or `DELETE` would
// make it: its request, and the change `write` makes under it
const changeReceipt = (
  { db, mongoClient },
  kind,
  id,
  { method, payload },
  write
) => {
  const request = seededRequest(forwardedOrganisationId, kind.path, payload, {
    method,
    params: { [kind.idParam]: id }
  })

  return recordRequest(
    mongoClient,
    db,
    version.requests,
    request,
    async (session) =>
      write(await kind.find(db, id), request.requestId, { session })
  )
}

const documented = {
  entityType: 'receipt',
  path: '/beta-3/deliveries/{deliveryId}/receipt',
  idParam: 'deliveryId',
  find: (db, deliveryId) => version.receipts.findReceiptRecord(db, deliveryId)
}

const undocumented = {
  entityType: 'undocumented-receipt',
  path: '/beta-3/receipts/{undocumentedReceiptId}',
  idParam: 'undocumentedReceiptId',
  find: (db, undocumentedReceiptId) =>
    version.undocumentedReceipts.findUndocumentedReceiptRecord(
      db,
      undocumentedReceiptId
    )
}

/**
 * Corrects a stored Receipt, as `PUT /deliveries/{deliveryId}/receipt` would.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId
 * @param {object} payload - the body sent
 * @returns {Promise<object>} the document as the update left it
 */
export const storeReceiptUpdate = (server, deliveryId, payload) =>
  changeReceipt(
    server,
    documented,
    deliveryId,
    { method: 'PUT', payload },
    (current, requestId, options) =>
      version.receipts.updateReceiptRecord(
        server.db,
        current,
        { requestId, reason: 'Receipt time corrected' },
        options
      )
  )

/**
 * Cancels a stored Receipt, as `DELETE /deliveries/{deliveryId}/receipt`
 * would, removing it.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} deliveryId
 * @returns {Promise<object>} its last revision, as the cancellation left it
 */
export const storeReceiptCancellation = (server, deliveryId) =>
  changeReceipt(
    server,
    documented,
    deliveryId,
    { method: 'DELETE', payload: null },
    (current, requestId, options) =>
      version.receipts.cancelReceiptRecord(
        server.db,
        current,
        { requestId, reason: 'Receipt recorded by mistake.' },
        options
      )
  )

/**
 * Corrects a stored undocumented Receipt, as
 * `PUT /receipts/{undocumentedReceiptId}` would.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} undocumentedReceiptId
 * @param {object} payload - the body sent
 * @returns {Promise<object>} the document as the update left it
 */
export const storeUndocumentedReceiptUpdate = (
  server,
  undocumentedReceiptId,
  payload
) =>
  changeReceipt(
    server,
    undocumented,
    undocumentedReceiptId,
    { method: 'PUT', payload },
    (current, requestId, options) =>
      version.undocumentedReceipts.updateUndocumentedReceiptRecord(
        server.db,
        current,
        { requestId, reason: 'Classification corrected' },
        options
      )
  )

/**
 * Cancels a stored undocumented Receipt, as
 * `DELETE /receipts/{undocumentedReceiptId}` would, removing it.
 *
 * @param {{ db: import('mongodb').Db, mongoClient: import('mongodb').MongoClient }} server
 * @param {string} undocumentedReceiptId
 * @returns {Promise<object>} its last revision, as the cancellation left it
 */
export const storeUndocumentedReceiptCancellation = (
  server,
  undocumentedReceiptId
) =>
  changeReceipt(
    server,
    undocumented,
    undocumentedReceiptId,
    { method: 'DELETE', payload: null },
    (current, requestId, options) =>
      version.undocumentedReceipts.cancelUndocumentedReceiptRecord(
        server.db,
        current,
        { requestId, reason: 'Receipt recorded by mistake.' },
        options
      )
  )

// A stored Receipt of either kind as the routes see it: its document, the
// body of the request that left it as it is, and its history, oldest first
const readStoredReceipt = async ({ db }, kind, id) => {
  const receipt = await kind.find(db, id)
  const history = await version.history.findEntityHistory(
    db,
    kind.entityType,
    receipt._id
  )
  const { requestId } = history.find(
    ({ revision }) => revision === receipt.revision
  )
  const request = await version.requests.findRequestRecord(db, requestId)

  return { receipt, body: fromPayload(request.payload), history }
}

/**
 * A stored Receipt as the routes see it: its document, the body of the
 * request that left it as it is, and its history, oldest first.
 *
 * @param {{ db: import('mongodb').Db }} server
 * @param {string} deliveryId
 * @returns {Promise<{ receipt: object, body: unknown, history: object[] }>}
 */
export const readReceipt = (server, deliveryId) =>
  readStoredReceipt(server, documented, deliveryId)

/**
 * A stored undocumented Receipt as the routes see it, as readReceipt.
 *
 * @param {{ db: import('mongodb').Db }} server
 * @param {string} undocumentedReceiptId
 * @returns {Promise<{ receipt: object, body: unknown, history: object[] }>}
 */
export const readUndocumentedReceipt = (server, undocumentedReceiptId) =>
  readStoredReceipt(server, undocumented, undocumentedReceiptId)

/**
 * The two kinds of Receipt, for route tests that run the scenarios they
 * share for both: one recorded against a Delivery of a Movement, at
 * `/deliveries/{deliveryId}/receipt`, and an undocumented one, recorded with
 * `POST /receipts` under an ID of its own, at
 * `/receipts/{undocumentedReceiptId}`. Each is stored and served apart, so
 * each says how it's stored, found and changed, and how a 404 reads.
 */
export const receiptKinds = [
  {
    name: 'a Receipt recorded against a Delivery',
    undocumented: false,
    entityType: 'receipt',
    url: (deliveryId) => `/beta-3/deliveries/${deliveryId}/receipt`,
    path: documented.path,
    idParam: documented.idParam,
    payload: receiptPayload,
    corrected: { ...receiptPayload, receiptDateTime: '2026-01-15T15:00:00Z' },
    // Its data access, and the names of its functions, so tests can spy on
    // them
    data: version.receipts,
    find: documented.find,
    findName: 'findReceiptRecord',
    updateName: 'updateReceiptRecord',
    cancelName: 'cancelReceiptRecord',
    notRecognised: (deliveryId) => `Delivery ID not recognised: ${deliveryId}`,
    // A cancelled one: its Delivery is still the organisation's
    cancelledDetail: (deliveryId) =>
      `No Receipt has been recorded for Delivery ${deliveryId}`,
    // Given they have recorded a Receipt, against their Delivery
    store: async (server, deliveryId, options) => {
      await storeDelivery(server, deliveryId, ['25HRA0B2'])
      return storeReceipt(server, deliveryId, options)
    },
    storeUpdate: storeReceiptUpdate,
    storeCancellation: storeReceiptCancellation,
    read: readReceipt
  },
  {
    name: 'an undocumented Receipt',
    undocumented: true,
    entityType: 'undocumented-receipt',
    url: (undocumentedReceiptId) => `/beta-3/receipts/${undocumentedReceiptId}`,
    path: undocumented.path,
    idParam: undocumented.idParam,
    payload: undocumentedReceiptPayload,
    // Its waste items' classification corrected
    corrected: {
      ...undocumentedReceiptPayload,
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
    data: version.undocumentedReceipts,
    find: undocumented.find,
    findName: 'findUndocumentedReceiptRecord',
    updateName: 'updateUndocumentedReceiptRecord',
    cancelName: 'cancelUndocumentedReceiptRecord',
    notRecognised: (undocumentedReceiptId) =>
      `Undocumented receipt ID not recognised: ${undocumentedReceiptId}`,
    // A cancelled one is removed, with nothing left to say it existed
    cancelledDetail: (undocumentedReceiptId) =>
      `Undocumented receipt ID not recognised: ${undocumentedReceiptId}`,
    // Given they have recorded an undocumented Receipt
    store: (server, undocumentedReceiptId, options) =>
      storeUndocumentedReceipt(server, undocumentedReceiptId, options),
    storeUpdate: storeUndocumentedReceiptUpdate,
    storeCancellation: storeUndocumentedReceiptCancellation,
    read: readUndocumentedReceipt
  }
]
