import { ObjectId } from 'mongodb'
import { documentStore } from './document-store.js'
import { ACTION, CREATED_REASON, newEntry } from './history-entry.js'

/**
 * What every entity's document carries about the request that created it.
 * Who sent it, and what was sent, is on that request's own document (see
 * request-store.js), found by `requestId`.
 *
 * @typedef {object} Envelope
 * @property {string} orgId - the organisation the entity belongs to
 * @property {string} requestId - the `x-request-id` of the request
 */

/**
 * An entity written outside a transaction: without one, the document could
 * commit while its history entry fails, so nothing is written. A session
 * alone isn't enough, as it may have no transaction started. Our bug, never
 * the caller's, so it's a 500.
 */
export class MissingTransactionError extends Error {
  constructor(collectionName) {
    super(
      `Writes to ${collectionName} need a session in a transaction, e.g. recordRequest's`
    )
    this.name = 'MissingTransactionError'
  }
}

/**
 * The one place an entity's documents are written: each is stamped with the
 * envelope every entity carries, then written through documentStore, with
 * its history entry in the same transaction. Every write must be in a
 * transaction, which for a route is recordRequest's, so the document, its
 * entry and the request the entry names (by the document's `requestId`) are
 * stored together.
 *
 * Every document starts at `revision` 0, and its `revision` is always that of
 * its latest history entry. Documents are only inserted for now; an update
 * will lock on `revision` and write the entry for the next one.
 *
 * @param {string} collectionName - e.g. `beta-3-g<N>-movements`
 * @param {import('./data-schemas.js').DataSchema} dataSchema
 * @param {object} logger
 * @param {object} options
 * @param {string} options.entityType - its history entries' `entityType`,
 * e.g. 'movement'
 * @param {ReturnType<typeof documentStore>} options.history - the version's
 * history collection
 */
export const entityStore = (
  collectionName,
  dataSchema,
  logger,
  { entityType, history }
) => {
  const documents = documentStore(collectionName, dataSchema, logger)

  // The session to write the documents and their entries in, which must be
  // in a transaction
  const sessionFor = (options) => {
    const session = options?.session
    if (!session?.inTransaction()) {
      throw new MissingTransactionError(collectionName)
    }
    return session
  }

  return {
    ...documents,

    /**
     * Inserts a document and its `created` history entry.
     *
     * @param {import('mongodb').Db} db
     * @param {object} document - from newDocument
     * @param {import('mongodb').InsertOneOptions} options - with the session of
     * recordRequest's transaction
     */
    insertOne: async (db, document, options) => {
      const session = sessionFor(options)
      await documents.insertOne(db, document, options)
      await history.insertOne(
        db,
        newEntry(entityType, document, ACTION.CREATED, CREATED_REASON),
        { session }
      )
    },

    /**
     * Inserts documents and their `created` history entries.
     *
     * @param {import('mongodb').Db} db
     * @param {object[]} documentsToInsert - from newDocument
     * @param {import('mongodb').BulkWriteOptions} options - with the session of
     * recordRequest's transaction
     */
    insertMany: async (db, documentsToInsert, options) => {
      const session = sessionFor(options)
      await documents.insertMany(db, documentsToInsert, options)
      await history.insertMany(
        db,
        documentsToInsert.map((document) =>
          newEntry(entityType, document, ACTION.CREATED, CREATED_REASON)
        ),
        { session }
      )
    },

    /**
     * A new document: the envelope plus the entity's business fields. Its
     * `_id` is internal, never exposed: the entity's public ID is one of its
     * own fields.
     *
     * @param {Envelope} envelope
     * @param {object} fields
     */
    newDocument: ({ orgId, requestId }, fields) => {
      const now = new Date()
      return {
        _id: new ObjectId(),
        orgId,
        requestId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        ...fields
      }
    }
  }
}
