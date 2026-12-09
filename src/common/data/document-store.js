// MongoDB's code for a document its collection's validator rejected
const DOCUMENT_FAILED_VALIDATION = 121

// MongoDB's details name the value it rejected (`consideredValue`), which can
// be personal data: kept out of the error, and so out of the logs
const withoutValues = (details) => {
  if (Array.isArray(details)) {
    return details.map(withoutValues)
  }
  if (typeof details !== 'object' || details === null) {
    return details
  }
  return Object.fromEntries(
    Object.entries(details)
      .filter(
        ([key]) => !key.startsWith('considered') || key === 'consideredType'
      )
      .map(([key, value]) => [key, withoutValues(value)])
  )
}

/**
 * A document MongoDB rejected as not matching its collection's DB schema: our
 * bug, never the caller's, so it's a 500. Nothing of a failed insertOne is
 * stored; an insertMany is all or nothing only in a transaction, as every
 * route's writes are (see record-request.js).
 */
export class DocumentValidationError extends Error {
  constructor(collectionName, errInfo) {
    super(`Document does not match the schema of ${collectionName}`)
    this.name = 'DocumentValidationError'
    // Which rules it broke and where, never the document's values
    this.details = withoutValues(errInfo?.details)
  }
}

// An insertOne's error has the errInfo; an insertMany's has it on the
// first write error, as an ordered insert stops there
const errInfoOf = (error) =>
  error.errInfo ?? [error.writeErrors].flat()[0]?.errInfo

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
 * The writes every stored document goes through. Each collection has its DB
 * schema as its validator (see sync-data-schemas.js), so MongoDB checks every
 * document; a rejected one is a DocumentValidationError.
 *
 * @param {string} collectionName - e.g. `beta-3-g<N>-movements`
 * @param {import('./data-schemas.js').DataSchema} dataSchema
 * @param {object} logger
 */
export const documentStore = (collectionName, dataSchema, logger) => {
  const rejected = (error) => {
    if (error.code !== DOCUMENT_FAILED_VALIDATION) {
      return error
    }
    const rejection = new DocumentValidationError(
      collectionName,
      errInfoOf(error)
    )
    logger.error(
      { collection: collectionName, details: rejection.details },
      rejection.message
    )
    return rejection
  }

  return {
    collectionName,

    dataSchema,

    /**
     * @param {import('mongodb').Db} db
     * @param {object} document - from newDocument
     * @param {import('mongodb').InsertOneOptions} [options] - e.g. a session
     */
    insertOne: async (db, document, options) => {
      try {
        await db.collection(collectionName).insertOne(document, options)
      } catch (error) {
        throw rejected(error)
      }
    },

    /**
     * @param {import('mongodb').Db} db
     * @param {object[]} documents - from newDocument
     * @param {import('mongodb').BulkWriteOptions} [options]
     */
    insertMany: async (db, documents, options) => {
      try {
        await db.collection(collectionName).insertMany(documents, options)
      } catch (error) {
        throw rejected(error)
      }
    },

    /**
     * @param {import('mongodb').Db} db
     * @param {import('mongodb').Filter<object>} filter
     * @param {import('mongodb').UpdateFilter<object>} update
     * @param {import('mongodb').UpdateOptions} [options] - e.g. a session
     * @returns {Promise<import('mongodb').UpdateResult>} with `matchedCount`
     * 0 when nothing matched, so nothing was written
     */
    updateOne: async (db, filter, update, options) => {
      try {
        return await db
          .collection(collectionName)
          .updateOne(filter, update, options)
      } catch (error) {
        throw rejected(error)
      }
    },

    /**
     * @param {import('mongodb').Db} db
     * @param {import('mongodb').Filter<object>} filter
     * @param {import('mongodb').DeleteOptions} [options] - e.g. a session
     * @returns {Promise<import('mongodb').DeleteResult>} with `deletedCount`
     * 0 when nothing matched, so nothing was removed. No document is
     * written, so it can't fail validation: its errors are MongoDB's own.
     */
    deleteOne: (db, filter, options) =>
      db.collection(collectionName).deleteOne(filter, options)
  }
}
