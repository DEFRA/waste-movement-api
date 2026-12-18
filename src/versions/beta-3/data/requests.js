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
   * The `DELETE` requests sent to a route for any of the given targets,
   * oldest first: e.g. every cancellation of a Movement's Collection. A
   * cancelled Collection or Receipt is removed, so this, with the history
   * entries each request wrote, is how one is found again.
   *
   * @param {import('mongodb').Db} db
   * @param {{ path: string, param: 'movementId' | 'deliveryId', values: string[] }} target -
   * `path` as the route declares it, with the version prefix, and the path
   * parameter's values to match
   * @returns {Promise<object[]>} the stored documents
   */
  findCancellationRequests: async (db, { path, param, values }) =>
    db
      .collection(store.collectionName)
      .find({ method: 'DELETE', path, [`params.${param}`]: { $in: values } })
      .sort({ createdAt: 1, _id: 1 })
      .toArray(),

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
