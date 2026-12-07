import Boom from '@hapi/boom'

/**
 * For a route's `options.validate.payload` where the request has no body,
 * as a `DELETE`: a 400 if one is sent. Hapi gives an empty body as null.
 *
 * @param {unknown} payload
 * @returns {null}
 */
export const validateNoPayload = (payload) => {
  if (payload === null || payload === undefined) {
    return null
  }
  throw Boom.badRequest('The request must not have a body')
}
