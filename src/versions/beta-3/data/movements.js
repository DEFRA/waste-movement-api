import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { ObjectId } from 'mongodb'
import { isDuplicateKeyError } from '#/common/data/duplicate-key.js'
import { storedPayload } from '#/common/data/payload.js'
import { withTransaction } from '#/common/data/with-transaction.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { isHazardous } from '../checks/waste-reference-data-checks.js'

const logger = createLogger()

/**
 * Another request changed the Movement between this one reading it and
 * writing its own change: a 409, through the route's error handling. Nothing
 * this request sent is stored.
 */
export class ConcurrentChangeError extends Error {
  constructor(movementId) {
    super(
      `Movement ${movementId} was changed by another request at the same time. Request it again before resending the change`
    )
    this.name = 'ConcurrentChangeError'
    this.statusCode = HTTP_STATUS.CONFLICT
  }
}

/**
 * Replaces a Movement with its next revision, made of `changes` (always the
 * envelope of the request making it and its `reasonForChange`), and keeps the
 * revision it replaced, as it was and under an _id of its own, in the
 * history: both in one transaction. Fails with a ConcurrentChangeError,
 * storing nothing, when `current` is no longer the stored revision.
 */
const revise = async (
  store,
  historyStore,
  db,
  mongoClient,
  current,
  changes
) => {
  const { orgId, clientId, clientName, requestId, reasonForChange, ...fields } =
    changes
  const next = {
    ...current,
    orgId,
    clientId,
    clientName,
    requestId,
    ...fields,
    revision: current.revision + 1,
    updatedAt: new Date(),
    reasonForChange
  }
  const superseded = { ...current, _id: new ObjectId() }

  try {
    await withTransaction(mongoClient, async (session) => {
      await historyStore.insertOne(db, superseded, { session })
      const { matchedCount } = await store.replaceOne(
        db,
        { _id: current._id, revision: current.revision },
        next,
        { session }
      )
      // Thrown inside, so the history entry is rolled back too
      if (matchedCount === 0) {
        throw new ConcurrentChangeError(current.movementId)
      }
    })

    return next
  } catch (error) {
    // Another request already kept this revision in the history
    throw isDuplicateKeyError(error)
      ? new ConcurrentChangeError(current.movementId)
      : error
  }
}

/**
 * The movement data access for one collection, e.g. `beta-3-g3-movements`,
 * and its history, e.g. `beta-3-g3-movement-history`. Their schemas and
 * indexes are in schemas/movement/ and schemas/movement-history/:
 * syncDataSchemas creates the collections with them. A unique index on
 * `movementId` stores a Movement once, and one on `movementId` and
 * `revision` keeps each of its revisions once.
 *
 * @param {ReturnType<typeof import('#/common/data/entity-store.js').entityStore>} store
 * @param {ReturnType<typeof import('#/common/data/entity-store.js').entityStore>} historyStore
 */
export const movementData = (store, historyStore) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,
  history: {
    collectionName: historyStore.collectionName,
    dataSchema: historyStore.dataSchema
  },

  /**
   * Looks up a movement record by its movement ID.
   *
   * @param {import('mongodb').Db} db
   * @param {string} movementId
   * @returns {Promise<object | null>} the stored document
   */
  getMovementRecord: async (db, movementId) =>
    db.collection(store.collectionName).findOne({ movementId }),

  /**
   * Looks up a Movement's earlier revisions, oldest first.
   *
   * @param {import('mongodb').Db} db
   * @param {string} movementId
   * @returns {Promise<object[]>} the stored history documents
   */
  findMovementHistory: async (db, movementId) =>
    db
      .collection(historyStore.collectionName)
      .find({ movementId })
      .sort({ revision: 1 })
      .toArray(),

  /**
   * Looks up the given movement IDs and returns the subset that exist, with
   * only whether each is hazardous, which is all a delivery needs.
   *
   * @param {import('mongodb').Db} db
   * @param {string[]} movementIds
   * @returns {Promise<{ movementId: string, isHazardous: boolean }[]>}
   */
  findMovements: async (db, movementIds) =>
    db
      .collection(store.collectionName)
      .find(
        { movementId: { $in: movementIds } },
        { projection: { _id: 0, movementId: 1, isHazardous: 1 } }
      )
      .toArray(),

  /**
   * Persists a new movement record. A `movementId` already stored is a
   * duplicate key error.
   *
   * @param {import('mongodb').Db} db
   * @param {{ movementId: string, payload: object } & import('#/common/data/entity-store.js').Envelope} movement -
   * `payload` is the `POST /movements` request body
   * @returns {Promise<{ movementId: string }>}
   */
  createMovementRecord: async (db, { movementId, payload, ...envelope }) => {
    try {
      await store.insertOne(
        db,
        // The request, plus only what POST /deliveries reads
        store.newDocument(envelope, {
          ...storedPayload(payload),
          movementId,
          isHazardous: isHazardous(payload),
          isCancelled: false,
          reasonForChange: null
        })
      )

      return { movementId }
    } catch (error) {
      logger.error({ error }, 'Failed to create movement')
      throw error
    }
  },

  /**
   * Updates a Movement: replaces it with its next revision, holding the new
   * request body and written by the update's request, and keeps the revision
   * it replaced in the history. Fails with a ConcurrentChangeError, storing
   * nothing, when `current` is no longer the stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {import('mongodb').MongoClient} mongoClient - for the transaction
   * @param {object} current - the stored document, as read
   * @param {{ payload: object, reasonForChange: string | null } & import('#/common/data/entity-store.js').Envelope} update -
   * `payload` is the `PUT /movements/{movementId}` request body, and
   * `reasonForChange` its `x-reason` header, when sent
   * @returns {Promise<object>} the stored document's new revision
   */
  updateMovementRecord: async (
    db,
    mongoClient,
    current,
    { payload, ...change }
  ) => {
    try {
      return await revise(store, historyStore, db, mongoClient, current, {
        ...change,
        ...storedPayload(payload),
        isHazardous: isHazardous(payload)
      })
    } catch (error) {
      logger.error({ error }, 'Failed to update movement')
      throw error
    }
  },

  /**
   * Cancels a Movement: replaces it with its next revision, the same request
   * marked cancelled and written by the cancelling request, and keeps the
   * revision it replaced in the history. Fails with a ConcurrentChangeError,
   * storing nothing, when `current` is no longer the stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {import('mongodb').MongoClient} mongoClient - for the transaction
   * @param {object} current - the stored document, as read
   * @param {{ reasonForChange: string } & import('#/common/data/entity-store.js').Envelope} cancellation -
   * `reasonForChange` is the `DELETE /movements/{movementId}` request's
   * `x-reason` header
   * @returns {Promise<object>} the stored document's new revision
   */
  cancelMovementRecord: async (db, mongoClient, current, cancellation) => {
    try {
      return await revise(store, historyStore, db, mongoClient, current, {
        ...cancellation,
        isCancelled: true
      })
    } catch (error) {
      logger.error({ error }, 'Failed to cancel movement')
      throw error
    }
  }
})
