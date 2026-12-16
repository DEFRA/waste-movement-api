import { ACTION } from '#/common/data/history-entry.js'
import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/**
 * The undocumented receipt data access for one collection, e.g.
 * `beta-3-g<N>-undocumented-receipts`. Its schema and indexes are in
 * schemas/undocumented-receipt/. An undocumented Receipt refers to no Delivery
 * or Movement: it's found by the `undocumentedReceiptId` `POST /receipts`
 * minted. Its body is never stored here: the latest is on the request of the
 * history entry for its current revision (see current-request.js). Cancelling
 * it removes it; its request and history stay.
 *
 * Kept apart from receiptData on purpose, so the two kinds of Receipt can
 * change independently (see docs/decisions.md).
 *
 * @param {ReturnType<typeof import('#/common/data/entity-store.js').entityStore>} store
 */
export const undocumentedReceiptData = (store) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,

  /**
   * Looks up an undocumented Receipt.
   *
   * @param {import('mongodb').Db} db
   * @param {string} undocumentedReceiptId
   * @returns {Promise<object | null>} the stored document
   */
  findUndocumentedReceiptRecord: async (db, undocumentedReceiptId) =>
    db.collection(store.collectionName).findOne({ undocumentedReceiptId }),

  /**
   * Persists an undocumented Receipt. An `undocumentedReceiptId` already
   * stored is a duplicate key error.
   *
   * @param {import('mongodb').Db} db
   * @param {{ undocumentedReceiptId: string } & import('#/common/data/entity-store.js').Envelope} undocumentedReceipt -
   * its request is stored apart (see recordRequest)
   * @param {import('mongodb').InsertOneOptions} [options] - e.g. a session
   * @returns {Promise<object>} the stored document
   */
  createUndocumentedReceiptRecord: async (
    db,
    { undocumentedReceiptId, ...envelope },
    options
  ) => {
    try {
      const document = store.newDocument(envelope, { undocumentedReceiptId })
      await store.insertOne(db, document, options)

      return document
    } catch (error) {
      logger.error({ error }, 'Failed to create undocumented receipt')
      throw error
    }
  },

  /**
   * Corrects an undocumented Receipt: its next revision, with an `updated`
   * history entry. It has no business fields to work out again from the
   * body, which is stored with the request (see recordRequest). A
   * ConcurrentChangeError, storing nothing, when `current` is no longer the
   * stored revision.
   *
   * @param {import('mongodb').Db} db
   * @param {object} current - the stored document, as read
   * @param {{ requestId: string, reason: string }} update - `reason` is the
   * `PUT` request's `x-reason`, decoded
   * @param {import('mongodb').UpdateOptions} options - with the session of
   * recordRequest's transaction
   * @returns {Promise<object>} the document as the update left it
   */
  updateUndocumentedReceiptRecord: async (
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
      logger.error({ error }, 'Failed to update undocumented receipt')
      throw error
    }
  },

  /**
   * Cancels an undocumented Receipt by removing it, with a `cancelled`
   * history entry for the revision it would have been. A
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
  cancelUndocumentedReceiptRecord: async (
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
      logger.error({ error }, 'Failed to cancel undocumented receipt')
      throw error
    }
  }
})
