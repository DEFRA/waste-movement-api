import { HTTP_STATUS } from '@defra/waste-movement-utils'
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
 * Another request changed the document between this one reading it and
 * writing its own change, so its `revision` no longer matched: a 409,
 * through the route's error handling. Nothing this request sent is stored.
 */
export class ConcurrentChangeError extends Error {
  constructor() {
    super(
      'It was changed by another request at the same time. Request it again before resending the change'
    )
    this.name = 'ConcurrentChangeError'
    this.statusCode = HTTP_STATUS.CONFLICT
  }
}

/**
 * entityStore's reviseOne, for its `documents` and `history`: the update,
 * locked on `current.revision`, then the entry for the revision it made.
 *
 * @param {{ documents: ReturnType<typeof documentStore>, history: ReturnType<typeof documentStore>, entityType: string }} store
 * @param {import('mongodb').Db} db
 * @param {{ current: { _id: ObjectId, revision: number }, fields: object, change: { action: string, requestId: string, reason: string } }} revision
 * @param {import('mongodb').UpdateOptions & { session: import('mongodb').ClientSession }} options
 * @returns {Promise<object>} the document as this change left it
 */
const revise = async (
  { documents, history, entityType },
  db,
  { current, fields, change },
  options
) => {
  const revised = {
    ...current,
    ...fields,
    revision: current.revision + 1,
    updatedAt: new Date()
  }

  const { matchedCount } = await documents.updateOne(
    db,
    { _id: current._id, revision: current.revision },
    {
      $set: { ...fields, updatedAt: revised.updatedAt },
      $inc: { revision: 1 }
    },
    options
  )
  if (matchedCount === 0) {
    throw new ConcurrentChangeError()
  }

  await history.insertOne(
    db,
    newEntry(
      entityType,
      { ...revised, requestId: change.requestId },
      change.action,
      change.reason
    ),
    { session: options.session }
  )

  return revised
}

/**
 * entityStore's removeOne, for its `documents` and `history`: the delete,
 * locked on `current.revision`, then the entry for the revision it would
 * have been, which outlives the document.
 *
 * @param {{ documents: ReturnType<typeof documentStore>, history: ReturnType<typeof documentStore>, entityType: string }} store
 * @param {import('mongodb').Db} db
 * @param {{ current: { _id: ObjectId, revision: number }, change: { action: string, requestId: string, reason: string } }} removal
 * @param {import('mongodb').DeleteOptions & { session: import('mongodb').ClientSession }} options
 * @returns {Promise<object>} the document as it would have been after the
 * change: its last revision, never stored
 */
const remove = async (
  { documents, history, entityType },
  db,
  { current, change },
  options
) => {
  const removed = {
    ...current,
    revision: current.revision + 1,
    updatedAt: new Date()
  }

  const { deletedCount } = await documents.deleteOne(
    db,
    { _id: current._id, revision: current.revision },
    options
  )
  if (deletedCount === 0) {
    throw new ConcurrentChangeError()
  }

  await history.insertOne(
    db,
    newEntry(
      entityType,
      { ...removed, requestId: change.requestId },
      change.action,
      change.reason
    ),
    { session: options.session }
  )

  return removed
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
 * its latest history entry. A change (reviseOne, or removeOne for an entity
 * cancelled by removing it) locks on `revision` and writes the entry for the
 * next one.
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
     * Writes a document's next revision: sets `fields` on it, with one more
     * `revision` and a new `updatedAt`, and inserts its history entry. Its
     * `requestId` stays that of the request that created it: the request
     * behind this change is on the entry. Locks on `revision`, so when
     * `current` is no longer the stored revision it's a
     * ConcurrentChangeError, before any entry is written.
     *
     * @param {import('mongodb').Db} db
     * @param {{ _id: ObjectId, revision: number }} current - the document as read
     * @param {object} fields - the business fields to set
     * @param {{ action: string, requestId: string, reason: string }} change -
     * the entry's `action` (one of ACTION), the request making the change, and
     * why the user made it
     * @param {import('mongodb').UpdateOptions} options - with the session of
     * recordRequest's transaction
     * @returns {Promise<object>} the document as this change left it
     */
    reviseOne: async (db, current, fields, change, options) =>
      revise(
        { documents, history, entityType },
        db,
        { current, fields, change },
        { ...options, session: sessionFor(options) }
      ),

    /**
     * Removes a document, as a Collection or Receipt is cancelled, and
     * inserts the entry for its next revision, which outlives it. Locks on
     * `revision`, so when `current` is no longer the stored revision, or is
     * already removed, it's a ConcurrentChangeError, before any entry is
     * written.
     *
     * @param {import('mongodb').Db} db
     * @param {{ _id: ObjectId, revision: number }} current - the document as read
     * @param {{ action: string, requestId: string, reason: string }} change -
     * the entry's `action` (one of ACTION), the request making the change, and
     * why the user made it
     * @param {import('mongodb').DeleteOptions} options - with the session of
     * recordRequest's transaction
     * @returns {Promise<object>} the document as the change would have left
     * it: its last revision, never stored
     */
    removeOne: async (db, current, change, options) =>
      remove(
        { documents, history, entityType },
        db,
        { current, change },
        { ...options, session: sessionFor(options) }
      ),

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
