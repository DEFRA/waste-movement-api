/**
 * A document that doesn't match its DB schema: our bug, never the caller's,
 * so it's a 500. Thrown before the write, so nothing is stored.
 */
export class DocumentValidationError extends Error {
  constructor(collectionName, errors) {
    super(`Document does not match the schema of ${collectionName}`)
    this.name = 'DocumentValidationError'
    // Only what locates the mismatch, never the document's values
    this.errors = errors.map(
      ({ instancePath, schemaPath, keyword, params }) => ({
        instancePath,
        schemaPath,
        keyword,
        params
      })
    )
  }
}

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
 * The writes every stored document goes through: each is checked against its
 * DB schema, then inserted.
 *
 * @param {string} collectionName - e.g. `beta-3-g<N>-movements`
 * @param {import('./data-schemas.js').DataSchema} dataSchema
 * @param {object} logger
 */
export const documentStore = (collectionName, dataSchema, logger) => {
  const assertValid = (document) => {
    if (!dataSchema.validate(document)) {
      const error = new DocumentValidationError(
        collectionName,
        dataSchema.validate.errors
      )
      logger.error(
        { collection: collectionName, errors: error.errors },
        error.message
      )
      throw error
    }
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
      assertValid(document)
      await db.collection(collectionName).insertOne(document, options)
    },

    /**
     * @param {import('mongodb').Db} db
     * @param {object[]} documents - from newDocument
     * @param {import('mongodb').BulkWriteOptions} [options]
     */
    insertMany: async (db, documents, options) => {
      documents.forEach(assertValid)
      await db.collection(collectionName).insertMany(documents, options)
    }
  }
}
