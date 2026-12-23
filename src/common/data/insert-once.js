import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { isDuplicateKeyError } from './duplicate-key.js'
import { hashPayload } from './payload.js'

/**
 * A different request than the one already stored under the same unique key:
 * a 409, through the route's error handling.
 */
export class AlreadyStoredError extends Error {
  constructor(message) {
    super(message)
    this.name = 'AlreadyStoredError'
    this.statusCode = HTTP_STATUS.CONFLICT
  }
}

/**
 * A stored entity whose request isn't: the two are written in one
 * transaction, so it's our fault, never the caller's, and a 500.
 */
export class MissingRequestError extends Error {
  constructor(requestId) {
    super(`The stored request ${requestId} is missing`)
    this.name = 'MissingRequestError'
  }
}

/**
 * Runs an insert into a collection with a unique index, for an entity that's
 * recorded once (e.g. a Movement's Collection). When the key is already
 * taken, the request that stored it decides: the same organisation's same
 * payload is the request resubmitted, e.g. a retry after a lost response, so
 * it succeeds again without storing anything; anything else is an
 * AlreadyStoredError.
 *
 * @param {object} logger
 * @param {object} options
 * @param {() => Promise<unknown>} options.insert
 * @param {() => Promise<{ requestId: string } | null>} options.findStored -
 * the document holding the unique key
 * @param {(requestId: string) => Promise<{ orgId: string, payloadHash: string } | null>} options.findRequest -
 * the stored request that created it
 * @param {{ orgId: string, payload: unknown }} options.request
 * @param {string} options.conflictMessage - the 409's detail
 * @param {object} [options.context] - logged with the outcome, e.g. `{ movementId }`
 * @returns {Promise<object>} the stored document: the one inserted, or for a
 * resubmission the one already stored
 */
export const insertOnce = async (
  logger,
  { insert, findStored, findRequest, request, conflictMessage, context = {} }
) => {
  try {
    return await insert()
  } catch (error) {
    if (!isDuplicateKeyError(error)) {
      throw error
    }
  }

  const stored = await findStored()
  const storedRequest = stored && (await findRequest(stored.requestId))

  if (stored && !storedRequest) {
    const error = new MissingRequestError(stored.requestId)
    logger.error({ ...context, requestId: stored.requestId }, error.message)
    throw error
  }

  const isResubmission =
    storedRequest?.orgId === request.orgId &&
    storedRequest.payloadHash === hashPayload(request.payload)

  if (!isResubmission) {
    logger.error(context, conflictMessage)
    throw new AlreadyStoredError(conflictMessage)
  }

  logger.info(context, 'Same request already stored, so not stored again')

  return stored
}
