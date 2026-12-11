import { ACTION } from '#/common/data/history-entry.js'
import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/**
 * The collection data access for one MongoDB collection, e.g.
 * `beta-3-g<N>-collections`. Its schema and indexes are in schemas/collection/.
 * Its body is never stored here: the latest is on the request of the history
 * entry for its current revision (see current-request.js). Cancelling it
 * removes it, freeing its `movementId` for a new Collection; its history stays.
 *
 * @param {ReturnType<typeof import('#/common/data/entity-store.js').entityStore>} store
 */
export const collectionData = (store) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,

  /**
   * Looks up a Movement's Collection.
   *
   * @param {import('mongodb').Db} db
   * @param {string} movementId
   * @returns {Promise<object | null>} the stored document
   */
  findCollectionRecord: async (db, movementId) =>
    db.collection(store.collectionName).findOne({ movementId }),

  /**
   * Persists a Movement's Collection. A Movement has one: a `movementId`
   * already stored is a duplicate key error.
   *
   * @param {import('mongodb').Db} db
   * @param {{ movementId: string } & import('#/common/data/entity-store.js').Envelope} collection -
   * its request is stored apart (see recordRequest)
   * @param {import('mongodb').InsertOneOptions} [options] - e.g. a session
   * @returns {Promise<object>} the stored document
   */
  createCollectionRecord: async (db, { movementId, ...envelope }, options) => {
    try {
      const document = store.newDocument(envelope, { movementId })
      await store.insertOne(db, document, options)

      return document
    } catch (error) {
      logger.error({ error }, 'Failed to create collection')
      throw error
    }
  },

  /**
   * Corrects a Collection: its next revision, with an `updated` history
   * entry. It has no business fields to work out again from the body, which
   * is stored with the request (see recordRequest). A ConcurrentChangeError,
   * storing nothing, when `current` is no longer the stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {object} current - the stored document, as read
   * @param {{ requestId: string, reason: string }} update - `reason` is the
   * `PUT /movements/{movementId}/collection` request's `x-reason`, decoded
   * @param {import('mongodb').UpdateOptions} options - with the session of
   * recordRequest's transaction
   * @returns {Promise<object>} the document as the update left it
   */
  updateCollectionRecord: async (
    db,
    current,
    { requestId, reason },
    options
  ) => {
    try {
      return await store.reviseOne(
        db,
        current,
        {},
        { action: ACTION.UPDATED, requestId, reason },
        options
      )
    } catch (error) {
      logger.error({ error }, 'Failed to update collection')
      throw error
    }
  },

  /**
   * Cancels a Collection by removing it, with a `cancelled` history entry
   * for the revision it would have been, so a new Collection can be recorded
   * for its Movement. A ConcurrentChangeError, storing nothing, when
   * `current` is no longer the stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {object} current - the stored document, as read
   * @param {{ requestId: string, reason: string }} cancellation - `reason` is
   * the `DELETE /movements/{movementId}/collection` request's `x-reason`,
   * decoded
   * @param {import('mongodb').DeleteOptions} options - with the session of
   * recordRequest's transaction
   * @returns {Promise<object>} its last revision, as the cancellation left it
   */
  cancelCollectionRecord: async (
    db,
    current,
    { requestId, reason },
    options
  ) => {
    try {
      return await store.removeOne(
        db,
        current,
        { action: ACTION.CANCELLED, requestId, reason },
        options
      )
    } catch (error) {
      logger.error({ error }, 'Failed to cancel collection')
      throw error
    }
  }
})
