import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/**
 * The delivery data access for one collection, e.g. `beta-3-g<N>-deliveries`.
 * Its schema and indexes are in schemas/delivery/: syncDataSchemas creates
 * the collection with them. Deliveries are looked up by `deliveryId`, which
 * isn't unique: a resubmitted hazardous Movement has a record per
 * submission, all with its Movement ID as their Delivery ID (see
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
   * Finds the Movement IDs delivered under the given delivery id. Reads
   * every record with that id, as a resubmitted hazardous Movement has more
   * than one (see createDeliveryRecords).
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
   * or change its Receipt. Reads every record with that id, as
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
   * The latest Delivery with this id that the organisation recorded, for
   * `GET /deliveries/{deliveryId}`. A resubmitted hazardous Movement has a
   * record per submission (see createDeliveryRecords), so the last one
   * stored wins. Another organisation's records are never returned.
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
   * Persists the deliveries one `POST /deliveries` request recorded, in
   * order, all referring to it by its `requestId`. Pass the session of
   * recordRequest's transaction, so a failure leaves none of them behind,
   * nor the request, and the caller can safely retry.
   *
   * NOTE: nothing stops the same data being stored twice: a Movement
   * submitted in a second delivery gets a second record, and a resubmitted
   * hazardous Movement produces two records with the same `deliveryId` (its
   * Movement ID).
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
