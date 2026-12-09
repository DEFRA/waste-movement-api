import { createLogger } from '#/common/helpers/logging/logger.js'

const logger = createLogger()

/**
 * The request data access for one collection, e.g. `beta-3-g<N>-requests`.
 * Its schema and indexes are in schemas/request/: a unique index on
 * `requestId` stores a request once. Every entity refers to the request that
 * created it by its `requestId`. Written through recordRequest, with what the
 * request created.
 *
 * @param {ReturnType<typeof import('#/common/data/request-store.js').requestStore>} store
 */
export const requestData = (store) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,

  /**
   * Looks up a stored request.
   *
   * @param {import('mongodb').Db} db
   * @param {string} requestId
   * @returns {Promise<object | null>} the stored document
   */
  findRequestRecord: async (db, requestId) =>
    db.collection(store.collectionName).findOne({ requestId }),

  /**
   * Looks up a request an organisation sent to a route for a Movement, e.g.
   * the `DELETE` that cancelled its Collection, which outlives the
   * Collection. Only a request that stored something is kept, so it's one
   * that succeeded. The latest, when there are several.
   *
   * @param {import('mongodb').Db} db
   * @param {{ orgId: string, method: string, path: string, movementId: string }} sent -
   * `path` is the route's, e.g. `/beta-3/movements/{movementId}/collection`
   * @returns {Promise<object | null>} the stored document
   */
  findMovementRequest: async (db, { orgId, method, path, movementId }) =>
    db
      .collection(store.collectionName)
      .findOne(
        { 'params.movementId': movementId, orgId, method, path },
        { sort: { _id: -1 } }
      ),

  /**
   * Persists a request: who sent it, and its body. A `requestId` already
   * stored is a duplicate key error.
   *
   * @param {import('mongodb').Db} db
   * @param {import('#/common/data/request-store.js').StoredRequest} request
   * @param {import('mongodb').InsertOneOptions} [options] - e.g. a session
   * @returns {Promise<object>} the stored document
   */
  createRequestRecord: async (db, request, options) => {
    try {
      const document = store.newDocument(request)
      await store.insertOne(db, document, options)

      return document
    } catch (error) {
      logger.error({ error }, 'Failed to create request')
      throw error
    }
  }
})
