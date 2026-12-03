import { ObjectId } from 'mongodb'
import { documentStore } from './document-store.js'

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
 * The one place an entity's documents are written: each is stamped with the
 * envelope every entity carries, then written through documentStore.
 *
 * Every document starts at `revision` 0. Documents are only inserted for now;
 * a `_history` collection will drive the revision once updates exist.
 *
 * @param {string} collectionName - e.g. `beta-3-g<N>-movements`
 * @param {import('./data-schemas.js').DataSchema} dataSchema
 * @param {object} logger
 */
export const entityStore = (collectionName, dataSchema, logger) => ({
  ...documentStore(collectionName, dataSchema, logger),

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
})
