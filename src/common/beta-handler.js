import { randomUUID } from 'node:crypto'
import { getTraceId } from '@defra/hapi-tracing'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { recordRequest } from './data/record-request.js'
import { storedRequestOf } from './stored-request.js'
import { getClient } from './client.js'
import { getOrganisationId } from './organisation.js'
import { handleBetaRouteError } from './route-errors.js'

// A write's body: its data, the meta of the record it left, and any
// data-quality warnings
const withValidation = (data, { meta }) => ({
  data,
  meta,
  validation: { warnings: [] }
})

// A beta route's success status and body follow from its method: a read
// returns the record's data with its meta (a read of no one record, its data
// alone), a write its result with the meta of the record it left and
// validation, and a delete nothing
const SUCCESS = {
  post: { status: HTTP_STATUS.CREATED, body: withValidation },
  get: {
    status: HTTP_STATUS.OK,
    body: (data, { meta }) => (meta ? { data, meta } : { data })
  },
  put: { status: HTTP_STATUS.OK, body: withValidation },
  delete: { status: HTTP_STATUS.NO_CONTENT, body: () => undefined }
}

/**
 * @typedef {object} BetaContext
 * @property {object} request - the Hapi request, after validation
 * @property {string} requestId - its trace ID, returned as x-request-id
 * @property {string} orgId
 * @property {{ clientId: string, clientName: string | null }} client
 * @property {<T>(work: (session: import('mongodb').ClientSession) => Promise<T>) => Promise<T>} record -
 * stores the request and what `work` writes, in one transaction (see recordRequest)
 * @property {(data?: unknown, options?: { message?: string, journey?: object[], meta?: object }) => object} respond -
 * the success response: its status and body follow from the method (see
 * SUCCESS), so a GET, POST or PUT passes `meta`, and a DELETE's 204 has no
 * body
 */

/**
 * What a beta handler is given. Throws a ValidationError for a request
 * without an organisation ID, and a MissingClientError for one without a
 * client ID.
 *
 * @param {{ requests: object }} version
 * @param {object} request - the Hapi request
 * @param {object} h - the Hapi response toolkit
 * @returns {BetaContext}
 */
const betaContext = (version, request, h) => {
  // The trace ID, returned as x-request-id: it links what this request
  // stores to the logs and to what the client sees
  const requestId = getTraceId() || randomUUID()
  const orgId = getOrganisationId(request)
  const client = getClient(request)

  const record = (work) =>
    recordRequest(
      request.mongoClient,
      request.db,
      version.requests,
      storedRequestOf(request, { requestId, orgId, client }),
      work
    )

  const respond = (data, options = {}) => {
    const { message, journey } = options

    if (journey) {
      request.app.journey = journey
    }

    const success = SUCCESS[request.method]

    if (!success) {
      throw new Error(
        `betaHandler has no success status for ${request.method.toUpperCase()} ${request.route.path}: add the method to SUCCESS`
      )
    }

    const response = h
      .response(success.body(data, options))
      .code(success.status)
      .header('x-request-id', requestId)

    return message ? response.message(message) : response
  }

  return { request, requestId, orgId, client, record, respond }
}

/**
 * Wraps a beta route's handler: works out who sent the request, gives the
 * handler the means to store it and to reply, and maps whatever it throws
 * (see handleBetaRouteError).
 *
 * @param {{ requests: object }} version - the version's data access
 * @param {(context: BetaContext) => Promise<object>} handle
 * @returns {(request: object, h: object) => Promise<object>} a Hapi handler
 */
export const betaHandler = (version, handle) => async (request, h) => {
  try {
    // Awaited, so a rejection is caught here
    return await handle(betaContext(version, request, h))
  } catch (error) {
    return handleBetaRouteError(error)
  }
}
