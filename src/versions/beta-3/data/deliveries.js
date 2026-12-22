import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/**
 * The delivery data access for one collection, e.g. `beta-3-g<N>-deliveries`.
 * Its schema and indexes are in schemas/delivery/: syncDataSchemas creates
 * the collection with them. Deliveries are looked up by `deliveryId`, which a
 * unique index keeps unique: a hazardous Movement's Delivery ID is its
 * Movement ID, so delivering it again is a duplicate key error (see
 * createDeliveryRecords). The Deliveries one request recorded share its
 * `requestId`.
 *
 * @param {ReturnType<typeof import('#/common/data/entity-store.js').entityStore>} store
 */
export const deliveryData = (store) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,

  /**
   * Finds the Movement IDs delivered under the given delivery id. A unique
   * index keeps `deliveryId` unique, so there's at most one record with it
   * (see createDeliveryRecords).
   *
   * @param {import('mongodb').Db} db
   * @param {string} deliveryId
   * @returns {Promise<string[] | null>} deduplicated; null when no delivery
   * exists
   */
  findDeliveryMovementIds: async (db, deliveryId) => {
    const deliveries = await db
      .collection(store.collectionName)
      .find({ deliveryId }, { projection: { movementIds: 1 } })
      .toArray()

    if (deliveries.length === 0) {
      return null
    }

    return [...new Set(deliveries.flatMap(({ movementIds }) => movementIds))]
  },

  /**
   * Who recorded a Delivery, and what it delivered, for the routes that read
   * or change its Receipt. Reads the record with that id, as
   * findDeliveryMovementIds does.
   *
   * @param {import('mongodb').Db} db
   * @param {string} deliveryId
   * @returns {Promise<{ orgIds: string[], movementIds: string[] } | null>}
   * each deduplicated; null when no Delivery exists
   */
  findDeliverySummary: async (db, deliveryId) => {
    const deliveries = await db
      .collection(store.collectionName)
      .find({ deliveryId }, { projection: { orgId: 1, movementIds: 1 } })
      .toArray()

    if (deliveries.length === 0) {
      return null
    }

    return {
      orgIds: [...new Set(deliveries.map(({ orgId }) => orgId))],
      movementIds: [
        ...new Set(deliveries.flatMap(({ movementIds }) => movementIds))
      ]
    }
  },

  /**
   * The Delivery with this id, if the organisation recorded it, for
   * `GET /deliveries/{deliveryId}`. A unique index keeps `deliveryId` unique
   * (see createDeliveryRecords). Another organisation's record is never
   * returned.
   *
   * @param {import('mongodb').Db} db
   * @param {string} deliveryId
   * @param {string} orgId
   * @returns {Promise<object | null>} the stored document; null when the
   * organisation recorded none with that id
   */
  findOwnDeliveryRecord: async (db, deliveryId, orgId) =>
    db
      .collection(store.collectionName)
      .findOne({ deliveryId, orgId }, { sort: { createdAt: -1, _id: -1 } }),

  /**
   * The Delivery with this id, whichever organisation recorded it, for
   * `GET /info/delivery-details/{deliveryId}`. A unique index keeps
   * `deliveryId` unique (see createDeliveryRecords).
   *
   * @param {import('mongodb').Db} db
   * @param {string} deliveryId
   * @returns {Promise<object | null>} the stored document; null when none
   * has that id
   */
  findDeliveryRecord: async (db, deliveryId) =>
    db.collection(store.collectionName).findOne({ deliveryId }),

  /**
   * Every Delivery a Movement was delivered in, oldest first: a non-hazardous
   * Movement submitted in a second delivery has one per delivery.
   *
   * @param {import('mongodb').Db} db
   * @param {string} movementId
   * @returns {Promise<object[]>} the stored documents
   */
  findMovementDeliveries: async (db, movementId) =>
    db
      .collection(store.collectionName)
      .find({ movementIds: movementId })
      .sort({ createdAt: 1, _id: 1 })
      .toArray(),

  /**
   * Persists the deliveries one `POST /deliveries` request recorded, in
   * order, all referring to it by its `requestId`. Pass the session of
   * recordRequest's transaction, so a failure leaves none of them behind,
   * nor the request, and the caller can safely retry.
   *
   * NOTE: a non-hazardous Movement submitted in a second delivery gets a
   * second record. A hazardous Movement submitted again is a duplicate key
   * error on `deliveryId` (its Movement ID), which aborts the transaction:
   * nothing the request recorded is stored.
   *
   * @param {import('mongodb').Db} db
   * @param {import('#/common/data/entity-store.js').Envelope} envelope
   * @param {{ deliveryId: string, movementIds: string[], wasteType: string }[]} groupings
   * @param {import('mongodb').BulkWriteOptions} [options] - e.g. a session
   * @returns {Promise<object[]>} the stored documents, in input order
   */
  createDeliveryRecords: async (db, envelope, groupings, options) => {
    try {
      // A grouping isn't in the request, it's worked out from the Movements
      // delivered
      const documents = groupings.map(
        ({ deliveryId, movementIds, wasteType }) =>
          store.newDocument(envelope, { deliveryId, movementIds, wasteType })
      )

      await store.insertMany(db, documents, { ...options, ordered: true })

      return documents
    } catch (error) {
      logger.error({ error }, 'Failed to create deliveries')
      throw error
    }
  }
})
