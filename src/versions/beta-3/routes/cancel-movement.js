import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { getTraceId } from '@defra/hapi-tracing'
import { getClient } from '#/common/client.js'
import { getOrganisationId } from '#/common/organisation.js'
import { handleBetaRouteError } from '#/common/route-errors.js'
import {
  REASON_HEADER,
  validateReasonHeader
} from '../checks/reason-for-change.js'
import { findOwnMovement } from './find-own-movement.js'

export const cancelMovement = (version) => ({
  method: 'DELETE',
  path: '/movements/{movementId}',
  options: {
    description: 'Cancel a Movement',
    notes:
      'Cancels a Movement, giving the reason in an `x-reason` header. Nothing is deleted: the Movement is kept with every version of it, but can no longer be read or changed. A second cancellation is a 410.',
    app: { journeyStep: 'movement-cancelled' },
    validate: {
      headers: validateReasonHeader({ isRequired: true }),
      params: version.validators.request('common/movement-id-params')
    },
    response: {
      status: {
        200: version.validators.response('movement/cancel-movement-response')
      }
    }
  },
  handler: async (request, h) => {
    const { movementId } = request.params
    const { logger, movements } = version

    try {
      const requestId = getTraceId() || randomUUID()
      const orgId = getOrganisationId(request)
      const client = getClient(request)
      const current = await findOwnMovement(version, request.db, {
        movementId,
        orgId,
        cancelledMessage: `Movement ${movementId} has already been cancelled`
      })

      const { revision } = await movements.cancelMovementRecord(
        request.db,
        request.mongoClient,
        current,
        {
          orgId,
          ...client,
          requestId,
          reasonForChange: request.headers[REASON_HEADER]
        }
      )

      logger.info(
        { movementId, revision },
        `Successfully cancelled waste movement ${movementId}`
      )
      request.app.journey = [{ movementId }]

      return h
        .response({
          data: { movementId, revision },
          validation: { warnings: [] }
        })
        .code(HTTP_STATUS.OK)
        .header('x-request-id', requestId)
        .message('Successfully cancelled a waste movement')
    } catch (error) {
      return handleBetaRouteError(error)
    }
  }
})
