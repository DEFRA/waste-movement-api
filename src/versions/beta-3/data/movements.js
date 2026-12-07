import { ACTION } from '#/common/data/history-entry.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { isHazardous } from '../checks/waste-reference-data-checks.js'

const logger = createLogger()

/**
 * The movement data access for one collection, e.g. `beta-3-g<N>-movements`.
 * Its schema and indexes are in schemas/movement/: syncDataSchemas creates
 * the collection with them, and a unique index on `movementId` stores a
 * Movement once. Its body is never stored here: the latest is on the request
 * of the history entry for its current revision (see find-own-movement.js).
 *
 * @param {ReturnType<typeof import('#/common/data/entity-store.js').entityStore>} store
 */
export const movementData = (store) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,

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
   * `payload` is the `POST /movements` request body, only read here: it's
   * stored with the request (see recordRequest)
   * @param {import('mongodb').InsertOneOptions} [options] - e.g. a session
   * @returns {Promise<{ movementId: string }>}
   */
  createMovementRecord: async (
    db,
    { movementId, payload, ...envelope },
    options
  ) => {
    try {
      await store.insertOne(
        db,
        // Only what POST /deliveries reads
        store.newDocument(envelope, {
          movementId,
          isHazardous: isHazardous(payload),
          isCancelled: false
        }),
        options
      )

      return { movementId }
    } catch (error) {
      logger.error({ error }, 'Failed to create movement')
      throw error
    }
  },

  /**
   * Updates a Movement to its next revision, with an `updated` history entry.
   * A ConcurrentChangeError, storing nothing, when `current` is no longer the
   * stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {object} current - the stored document, as read
   * @param {{ requestId: string, payload: object, reason: string }} update -
   * `payload` is the `PUT /movements/{movementId}` request body, only read
   * here: it's stored with the request (see recordRequest). `reason` is its
   * `x-reason`, decoded
   * @param {import('mongodb').UpdateOptions} options - with the session of
   * recordRequest's transaction
   * @returns {Promise<object>} the document as the update left it
   */
  updateMovementRecord: async (
    db,
    current,
    { requestId, payload, reason },
    options
  ) => {
    try {
      return await store.reviseOne(
        db,
        current,
        // Only what POST /deliveries reads
        { isHazardous: isHazardous(payload) },
        { action: ACTION.UPDATED, requestId, reason },
        options
      )
    } catch (error) {
      logger.error({ error }, 'Failed to update movement')
      throw error
    }
  },

  /**
   * Cancels a Movement: marks its next revision cancelled, with a
   * `cancelled` history entry. It's kept, not removed. A
   * ConcurrentChangeError, storing nothing, when `current` is no longer the
   * stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {object} current - the stored document, as read
   * @param {{ requestId: string, reason: string }} cancellation - `reason` is
   * the `DELETE /movements/{movementId}` request's `x-reason`, decoded
   * @param {import('mongodb').UpdateOptions} options - with the session of
   * recordRequest's transaction
   * @returns {Promise<object>} the document as the cancellation left it
   */
  cancelMovementRecord: async (db, current, { requestId, reason }, options) => {
    try {
      return await store.reviseOne(
        db,
        current,
        { isCancelled: true },
        { action: ACTION.CANCELLED, requestId, reason },
        options
      )
    } catch (error) {
      logger.error({ error }, 'Failed to cancel movement')
      throw error
    }
  }
})
