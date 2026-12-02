import { isDeepStrictEqual } from 'node:util'
import Boom from '@hapi/boom'
import { ERROR_TYPE } from '@defra/waste-movement-utils'

/**
 * The header a client gives its reason in, for cancelling a Movement or
 * changing what it says about the waste.
 */
export const REASON_HEADER = 'x-reason'

// The long free-text tier: see "Free text has a maxLength" in schemas/README.md
export const REASON_MAX_LENGTH = 5000

// The parts of a Movement whose change needs a reason: what the waste is and
// how much, and who else is involved in it
const reasonedTopLevelFields = [
  'supportingReferences',
  'specialHandlingRequirements',
  'brokerOrDealer'
]
const reasonedWasteItemFields = ['classification', 'physicalDetails']

const quote = (value) => `'${value}'`

const toBadRequestDetail = (message, type) => ({
  message,
  path: [REASON_HEADER],
  type
})

/**
 * Checks the `x-reason` header. It's free text: not blank, and at most
 * REASON_MAX_LENGTH characters.
 *
 * @param {object} headers - the request's headers, names lower-cased
 * @param {{ isRequired: boolean }} options
 * @returns {object[]} the errors, in the error-mapping detail shape
 */
export const reasonHeaderErrors = (headers, { isRequired }) => {
  const reason = headers[REASON_HEADER]

  if (reason === undefined) {
    return isRequired
      ? [
          toBadRequestDetail(
            `${quote(REASON_HEADER)} is required`,
            ERROR_TYPE.NOT_PROVIDED
          )
        ]
      : []
  }
  if (reason.trim() === '') {
    return [
      toBadRequestDetail(
        `${quote(REASON_HEADER)} must not be blank`,
        ERROR_TYPE.INVALID_VALUE
      )
    ]
  }
  if (reason.length > REASON_MAX_LENGTH) {
    return [
      toBadRequestDetail(
        `${quote(REASON_HEADER)} must NOT have more than ${REASON_MAX_LENGTH} characters`,
        ERROR_TYPE.OUT_OF_RANGE
      )
    ]
  }
  return []
}

/**
 * For a route's `options.validate.headers`: throws a Boom 400 carrying the
 * reasonHeaderErrors as `details`, which the RFC 9457 formatter reports as
 * `errors`.
 *
 * @param {{ isRequired: boolean }} options
 */
export const validateReasonHeader = (options) => (headers) => {
  const details = reasonHeaderErrors(headers, options)
  if (details.length === 0) {
    return headers
  }
  const boomError = Boom.badRequest(details.map((d) => d.message).join('. '))
  boomError.details = details
  throw boomError
}

const needsReason = (path) => ({
  message: `${quote(REASON_HEADER)} is required for a change to this item`,
  path,
  type: ERROR_TYPE.NOT_PROVIDED
})

/**
 * Where an update changes something that needs a reason: a waste item's
 * classification or physical details, or the Movement's supporting
 * references, special handling requirements or brokers or dealers. Adding or
 * removing a waste item changes both of its parts. Keys in another order are
 * not a change; items in another order are.
 *
 * @param {object} stored - the Movement's stored request body
 * @param {object} updated - the update's request body
 * @returns {object[]} one error, in the error-mapping detail shape, for each
 * part changed, to report when no reason was given
 */
export const changesNeedingReason = (stored, updated) => {
  const storedItems = stored.wasteItems ?? []
  const updatedItems = updated.wasteItems ?? []
  const itemCount = Math.max(storedItems.length, updatedItems.length)

  const wasteItemChanges = Array.from({ length: itemCount }, (_, index) =>
    reasonedWasteItemFields
      .filter(
        (field) =>
          !isDeepStrictEqual(
            storedItems[index]?.[field],
            updatedItems[index]?.[field]
          )
      )
      .map((field) => needsReason(['wasteItems', String(index), field]))
  ).flat()

  const topLevelChanges = reasonedTopLevelFields
    .filter((field) => !isDeepStrictEqual(stored[field], updated[field]))
    .map((field) => needsReason([field]))

  return [...wasteItemChanges, ...topLevelChanges]
}
