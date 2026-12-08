/**
 * The history data access for one collection, e.g. `beta-3-g<N>-history`:
 * the read side, for tests, for looking things up by hand, and later for the
 * outbox. Entries are only written by entityStore, with the change they
 * record. Its schema and indexes are in schemas/history/.
 *
 * @param {ReturnType<typeof import('#/common/data/document-store.js').documentStore>} store
 */
export const historyData = (store) => ({
  // For syncDataSchemas, at boot
  collectionName: store.collectionName,
  dataSchema: store.dataSchema,

  /**
   * One document's history, oldest first.
   *
   * @param {import('mongodb').Db} db
   * @param {string} entityType - e.g. 'delivery'
   * @param {import('mongodb').ObjectId} entityId - the live document's `_id`
   * @returns {Promise<object[]>}
   */
  findEntityHistory: (db, entityType, entityId) =>
    db
      .collection(store.collectionName)
      .find({ entityType, entityId })
      .sort({ revision: 1 })
      .toArray(),

  /**
   * The entry for one revision of a document: for its current revision, the
   * change that left it as it is, whose request holds its latest body.
   *
   * @param {import('mongodb').Db} db
   * @param {string} entityType - e.g. 'movement'
   * @param {import('mongodb').ObjectId} entityId - the live document's `_id`
   * @param {number} revision
   * @returns {Promise<object | null>}
   */
  findRevisionEntry: (db, entityType, entityId, revision) =>
    db
      .collection(store.collectionName)
      .findOne({ entityType, entityId, revision }),

  /**
   * Everything one request changed, including what the service created
   * behind the scenes, e.g. each Delivery of a `POST /deliveries`, or an
   * undocumented receipt's empty Delivery. They were changed together, in
   * one transaction, so their order means nothing: sorted by `_id` only so
   * the list is stable.
   *
   * @param {import('mongodb').Db} db
   * @param {string} requestId
   * @returns {Promise<object[]>}
   */
  findRequestHistory: (db, requestId) =>
    db
      .collection(store.collectionName)
      .find({ requestId })
      .sort({ _id: 1 })
      .toArray()
})
