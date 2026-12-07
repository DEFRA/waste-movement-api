import Boom from '@hapi/boom'
import { ERROR_TYPE } from '@defra/waste-movement-utils'

/**
 * The header every `PUT` and `DELETE` gives its reason in: why the event is
 * being corrected or cancelled. See schemas/common/reason.schema.json.
 */
export const REASON_HEADER = 'x-reason'

// Counted once decoded, which the schema's pattern can't do
export const REASON_MAX_LENGTH = 280

const REASON_SCHEMA = 'common/reason.schema.json'

const utf8 = new TextDecoder('utf-8', { fatal: true })

/**
 * The text of an RFC 9651 Display String, `%"…"`: its percent-encoded bytes
 * decoded as UTF-8. Only for a value that matches the reason schema.
 *
 * @param {string} displayString
 * @returns {string | null} null when the bytes aren't valid UTF-8
 */
export const decodeReason = (displayString) => {
  const encoded = displayString.slice(2, -1)
  const bytes = []
  for (let index = 0; index < encoded.length; index++) {
    if (encoded[index] === '%') {
      bytes.push(Number.parseInt(encoded.slice(index + 1, index + 3), 16))
      index += 2
    } else {
      bytes.push(encoded.charCodeAt(index))
    }
  }
  try {
    return utf8.decode(Uint8Array.from(bytes))
  } catch {
    return null
  }
}

const quote = (value) => `'${value}'`

const detail = (message, type) => ({ message, path: [REASON_HEADER], type })

/**
 * Checks the `x-reason` header: sent, a Display String as the reason schema
 * says, valid UTF-8, not blank, and at most REASON_MAX_LENGTH characters
 * once decoded.
 *
 * @param {{ validate: (schemaId: string, value: unknown) => boolean }} validators -
 * the version's
 * @param {object} headers - the request's headers, names lower-cased
 * @returns {object[]} the errors, in the error-mapping detail shape
 */
export const reasonHeaderErrors = (validators, headers) => {
  const reason = headers[REASON_HEADER]

  if (reason === undefined) {
    return [
      detail(`${quote(REASON_HEADER)} is required`, ERROR_TYPE.NOT_PROVIDED)
    ]
  }

  const text = validators.validate(REASON_SCHEMA, reason)
    ? decodeReason(reason)
    : null
  if (text === null) {
    return [
      detail(
        `${quote(REASON_HEADER)} must be an RFC 9651 Display String, %"…", with non-ASCII bytes, '%' and '"' percent-encoded as lower-case UTF-8 hex`,
        ERROR_TYPE.INVALID_FORMAT
      )
    ]
  }
  if (text.trim() === '') {
    return [
      detail(
        `${quote(REASON_HEADER)} must not be blank`,
        ERROR_TYPE.INVALID_VALUE
      )
    ]
  }
  if ([...text].length > REASON_MAX_LENGTH) {
    return [
      detail(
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
 * `errors`. The handler reads the reason with reasonOf.
 *
 * @param {object} validators - the version's
 */
export const validateReasonHeader = (validators) => (headers) => {
  const details = reasonHeaderErrors(validators, headers)
  if (details.length === 0) {
    return headers
  }
  const boomError = Boom.badRequest(details.map((d) => d.message).join('. '))
  boomError.details = details
  throw boomError
}

/**
 * The reason a request gave, decoded: for its history entry.
 *
 * @param {object} request - Hapi request, its headers validated by
 * validateReasonHeader
 * @returns {string}
 */
export const reasonOf = (request) =>
  decodeReason(request.headers[REASON_HEADER])
