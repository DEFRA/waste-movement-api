import { ACTION } from '#/common/data/history-entry.js'
import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/**
 * The receipt data access for one collection, e.g. `beta-3-g<N>-receipts`. Its
 * schema and indexes are in schemas/receipt/. Its body is never stored here:
 * the latest is on the request of the history entry for its current revision
 * (see current-request.js). Cancelling it removes it, freeing its
 * `deliveryId`; its request and history stay.
 *
 * @param {ReturnType<typeof import('#/common/data/entity-store.js').entityStore>} store
 */
export const receiptData = (store) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,

  /**
   * Looks up a Delivery's Receipt.
   *
   * @param {import('mongodb').Db} db
   * @param {string} deliveryId
   * @returns {Promise<object | null>} the stored document
   */
  findReceiptRecord: async (db, deliveryId) =>
    db.collection(store.collectionName).findOne({ deliveryId }),

  /**
   * The Receipts of the given Deliveries, oldest first: a Delivery has one at
   * a time, so at most one each.
   *
   * @param {import('mongodb').Db} db
   * @param {string[]} deliveryIds
   * @returns {Promise<object[]>} the stored documents
   */
  findReceiptRecords: async (db, deliveryIds) =>
    db
      .collection(store.collectionName)
      .find({ deliveryId: { $in: deliveryIds } })
      .sort({ createdAt: 1, _id: 1 })
      .toArray(),

  /**
   * Persists a Delivery's Receipt. A Delivery has one at a time: a
   * `deliveryId` already stored is a duplicate key error.
   *
   * @param {import('mongodb').Db} db
   * @param {{ deliveryId: string } & import('#/common/data/entity-store.js').Envelope} receipt -
   * its request is stored apart (see recordRequest)
   * @param {import('mongodb').InsertOneOptions} [options] - e.g. a session
   * @returns {Promise<object>} the stored document
   */
  createReceiptRecord: async (db, { deliveryId, ...envelope }, options) => {
    try {
      const document = store.newDocument(envelope, { deliveryId })
      await store.insertOne(db, document, options)

      return document
    } catch (error) {
      logger.error({ error }, 'Failed to create receipt')
      throw error
    }
  },

  /**
   * Corrects a Receipt: its next revision, with an `updated` history entry.
   * It has no business fields to work out again from the body, which is
   * stored with the request (see recordRequest). A ConcurrentChangeError,
   * storing nothing, when `current` is no longer the stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {object} current - the stored document, as read
   * @param {{ requestId: string, reason: string }} update - `reason` is the
   * `PUT` request's `x-reason`, decoded
   * @param {import('mongodb').UpdateOptions} options - with the session of
   * recordRequest's transaction
   * @returns {Promise<object>} the document as the update left it
   */
  updateReceiptRecord: async (db, current, { requestId, reason }, options) => {
    try {
      return await store.reviseOne(
        db,
        current,
        {},
        { action: ACTION.UPDATED, requestId, reason },
        options
      )
    } catch (error) {
      logger.error({ error }, 'Failed to update receipt')
      throw error
    }
  },

  /**
   * Cancels a Receipt by removing it, with a `cancelled` history entry for
   * the revision it would have been. Its Delivery is untouched. A
   * ConcurrentChangeError, storing nothing, when `current` is no longer the
   * stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {object} current - the stored document, as read
   * @param {{ requestId: string, reason: string }} cancellation - `reason` is
   * the `DELETE` request's `x-reason`, decoded
   * @param {import('mongodb').DeleteOptions} options - with the session of
   * recordRequest's transaction
   * @returns {Promise<object>} its last revision, as the cancellation left it
   */
  cancelReceiptRecord: async (db, current, { requestId, reason }, options) => {
    try {
      return await store.removeOne(
        db,
        current,
        { action: ACTION.CANCELLED, requestId, reason },
        options
      )
    } catch (error) {
      logger.error({ error }, 'Failed to cancel receipt')
      throw error
    }
  }
})
