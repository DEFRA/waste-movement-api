import { ACTION } from '#/common/data/history-entry.js'
import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/**
 * The delivery data access for one collection, e.g. `beta-3-g<N>-deliveries`.
 * Its schema and indexes are in schemas/delivery/: syncDataSchemas creates
 * the collection with them. A request records one Delivery. Deliveries are
 * looked up by `deliveryId`, which a unique index keeps unique: a hazardous
 * Movement's Delivery ID is its Movement ID, so delivering it again is a
 * duplicate key error (see createDeliveryRecord).
 *
 * @param {ReturnType<typeof import('#/common/data/entity-store.js').entityStore>} store
 */
export const deliveryData = (store) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,

  /**
   * The Delivery with this id, whichever organisation recorded it and
   * whether or not it's cancelled: a Receipt can be recorded against any
   * Delivery, and a hazardous Movement is delivered once by anyone.
   *
   * @param {import('mongodb').Db} db
   * @param {string} deliveryId
   * @returns {Promise<object | null>} the stored document; null when none
   * has that id
   */
  findDeliveryRecord: async (db, deliveryId) =>
    db.collection(store.collectionName).findOne({ deliveryId }),

  /**
   * The Delivery with this id, if the organisation recorded it, for
   * `GET` and `DELETE /deliveries/{deliveryId}`. Another organisation's
   * record is never returned.
   *
   * @param {import('mongodb').Db} db
   * @param {string} deliveryId
   * @param {string} orgId
   * @returns {Promise<object | null>} the stored document; null when the
   * organisation recorded none with that id
   */
  findOwnDeliveryRecord: async (db, deliveryId, orgId) =>
    db.collection(store.collectionName).findOne({ deliveryId, orgId }),

  /**
   * Every Delivery a Movement was in that hasn't been cancelled, oldest
   * first: a non-hazardous Movement delivered again has one per Delivery.
   *
   * @param {import('mongodb').Db} db
   * @param {string} movementId
   * @returns {Promise<object[]>} the stored documents
   */
  findMovementDeliveries: async (db, movementId) =>
    db
      .collection(store.collectionName)
      .find({ movementIds: movementId, isCancelled: false })
      .sort({ createdAt: 1, _id: 1 })
      .toArray(),

  /**
   * Persists the Delivery a request recorded, referring to it by its
   * `requestId`. Pass the session of recordRequest's transaction, so a
   * failure leaves neither behind and the caller can safely retry.
   *
   * NOTE: a non-hazardous Movement delivered again gets a second record,
   * under a new Delivery ID. A hazardous Movement delivered again is a
   * duplicate key error on `deliveryId` (its Movement ID): its route resolves
   * that with insertOnce.
   *
   * @param {import('mongodb').Db} db
   * @param {import('#/common/data/entity-store.js').Envelope} envelope
   * @param {{ deliveryId: string, movementIds: string[], wasteType: string }} delivery
   * @param {import('mongodb').InsertOneOptions} [options] - e.g. a session
   * @returns {Promise<object>} the stored document
   */
  createDeliveryRecord: async (
    db,
    envelope,
    { deliveryId, movementIds, wasteType },
    options
  ) => {
    try {
      const document = store.newDocument(envelope, {
        deliveryId,
        movementIds,
        wasteType,
        isCancelled: false
      })

      await store.insertOne(db, document, options)

      return document
    } catch (error) {
      logger.error({ error }, 'Failed to create delivery')
      throw error
    }
  },

  /**
   * Cancels a Delivery: it is kept, marked `isCancelled`, as its next
   * revision, with a `cancelled` history entry.
   *
   * @param {import('mongodb').Db} db
   * @param {object} current - the document as read
   * @param {{ requestId: string, reason: string }} change
   * @param {import('mongodb').UpdateOptions} options - with the session of
   * recordRequest's transaction
   * @returns {Promise<object>} the document as the cancellation left it
   */
  cancelDeliveryRecord: async (db, current, { requestId, reason }, options) => {
    try {
      return await store.reviseOne(
        db,
        current,
        { isCancelled: true },
        { action: ACTION.CANCELLED, requestId, reason },
        options
      )
    } catch (error) {
      logger.error({ error }, 'Failed to cancel delivery')
      throw error
    }
  }
})
