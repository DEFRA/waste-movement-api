import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { getTraceId } from '@defra/hapi-tracing'
import { fromPayload } from '#/common/data/payload.js'
import { getOrganisationId } from '#/common/organisation.js'
import { handleBetaRouteError } from '#/common/route-errors.js'
import { findCurrentRequest, findOwnMovement } from './find-own-movement.js'

/**
 * @param {object} movement - the stored document
 * @param {object} currentRequest - the stored request that left it as it is
 * @returns {object} the 200 response body
 */
const toResponseBody = ({ revision, createdAt, updatedAt }, { payload }) => ({
  data: fromPayload(payload),
  meta: {
    // The API counts from 1, the stored revision from 0
    revision: revision + 1,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString()
  }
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
  handler: async (request, h) => {
    const { movementId } = request.params

    try {
      const requestId = getTraceId() || randomUUID()
      const orgId = getOrganisationId(request)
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

      return h
        .response(toResponseBody(movement, currentRequest))
        .code(HTTP_STATUS.OK)
        .header('x-request-id', requestId)
    } catch (error) {
      return handleBetaRouteError(error)
    }
  }
})
