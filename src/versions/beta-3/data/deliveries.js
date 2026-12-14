import { isHazardous } from '../checks/waste-reference-data-checks.js'
import { WASTE_TYPE } from '../checks/waste-type.js'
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
   * @returns {Promise<string[] | null>} deduplicated (empty for an
   * undocumented receipt's delivery); null when no delivery exists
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
   * each deduplicated; `movementIds` is empty for an undocumented Receipt's
   * Delivery, as a Delivery recorded by `POST /deliveries` has at least one;
   * null when no Delivery exists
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
   * Persists the empty delivery an undocumented receipt creates. It refers to
   * that receipt's request, as the receipt does, and its waste type comes
   * from that request's waste items, as a movement's does.
   *
   * @param {import('mongodb').Db} db
   * @param {{ deliveryId: string, payload: object } & import('#/common/data/entity-store.js').Envelope} delivery -
   * `payload` is the `POST /receipts` request body, only read here: it's
   * stored with the request (see recordRequest)
   * @param {import('mongodb').InsertOneOptions} [options] - e.g. a session
   * @returns {Promise<{ deliveryId: string }>}
   */
  createUndocumentedDeliveryRecord: async (
    db,
    { deliveryId, payload, ...envelope },
    options
  ) => {
    try {
      await store.insertOne(
        db,
        store.newDocument(envelope, {
          deliveryId,
          movementIds: [],
          wasteType: isHazardous(payload)
            ? WASTE_TYPE.HAZARDOUS
            : WASTE_TYPE.NON_HAZARDOUS
        }),
        options
      )

      return { deliveryId }
    } catch (error) {
      logger.error({ error }, 'Failed to create delivery')
      throw error
    }
  },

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
