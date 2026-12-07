import { betaHandler } from '#/common/beta-handler.js'
import { fromPayload } from '#/common/data/payload.js'
import { findCurrentRequest, findOwnMovement } from './find-own-movement.js'

/**
 * @param {object} movement - the stored document
 * @returns {object} the 200 response's meta
 */
const toMeta = ({ revision, createdAt, updatedAt }) => ({
  // The API counts from 1, the stored revision from 0
  revision: revision + 1,
  createdAt: createdAt.toISOString(),
  updatedAt: updatedAt.toISOString()
})

export const getMovement = (version) => ({
  method: 'GET',
  path: '/movements/{movementId}',
  options: {
    description: 'Get a Movement',
    notes:
      'Returns the latest version of a Movement the organisation created, in the shape `PUT` accepts, with its revision and when it was last changed. Another organisation’s Movement is a 404, as for an ID that has not been issued, and a cancelled one is a 410.',
    validate: {
      params: version.validators.request('collection/movement-id-params')
    },
    response: {
      status: {
        200: version.validators.response('movement/get-movement-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, respond } = context
    const { movementId } = request.params

    const movement = await findOwnMovement(version, request.db, {
      movementId,
      orgId,
      cancelledMessage: `Movement ${movementId} has been cancelled`
    })
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      movement
    )

    return respond(fromPayload(currentRequest.payload), {
      meta: toMeta(movement)
    })
  })
})
