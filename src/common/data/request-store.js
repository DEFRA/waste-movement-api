import { ObjectId } from 'mongodb'
import { documentStore } from './document-store.js'
import { storedPayload } from './payload.js'

/**
 * A request that created or changed something: who sent it, and its body.
 *
 * @typedef {object} StoredRequest
 * @property {string} requestId - its trace ID, returned as `x-request-id`,
 * which entities refer to
 * @property {string} orgId - the organisation it was for
 * @property {string} clientId - the software provider that sent it (see client.js)
 * @property {string | null} clientName - its name, when known
 * @property {unknown} payload - the validated request body
 */

/**
 * Where request bodies are written, once each, apart from the entities they
 * create: they may hold personal data, and one request can create several
 * entities. A request is never changed once stored.
 *
 * @param {string} collectionName - e.g. `beta-3-g<N>-requests`
 * @param {import('./data-schemas.js').DataSchema} dataSchema
 * @param {object} logger
 */
export const requestStore = (collectionName, dataSchema, logger) => ({
  ...documentStore(collectionName, dataSchema, logger),

  /**
   * A new request document, with its payload and its hash. Its `_id` is
   * internal: it's found by `requestId`.
   *
   * @param {StoredRequest} request
   */
  newDocument: ({ requestId, orgId, clientId, clientName, payload }) => ({
    _id: new ObjectId(),
    requestId,
    orgId,
    clientId,
    clientName,
    createdAt: new Date(),
    ...storedPayload(payload)
  })
})
