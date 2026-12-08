import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { getTraceId } from '@defra/hapi-tracing'
import { recordRequest } from '#/common/data/record-request.js'
import { storedRequestOf } from '#/common/stored-request.js'
import { getClient } from '#/common/client.js'
import { getOrganisationId } from '#/common/organisation.js'
import { handleBetaRouteError } from '#/common/route-errors.js'
import { validateNoPayload } from '#/common/validation/no-payload.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { findOwnMovement } from './find-own-movement.js'

export const cancelMovement = (version) => ({
  method: 'DELETE',
  path: '/movements/{movementId}',
  options: {
    description: 'Cancel a Movement',
    notes:
      'Cancels a Movement, giving the reason in an `x-reason` header. Nothing is deleted: the Movement is kept with its history, but can no longer be read or changed. A second cancellation is a 410.',
    app: { journeyStep: 'movement-cancelled' },
    validate: {
      headers: validateReasonHeader(version.validators),
      params: version.validators.request('collection/movement-id-params'),
      payload: validateNoPayload
    }
  },
  handler: async (request, h) => {
    const { movementId } = request.params
    const { logger, movements } = version

    try {
      // The trace ID, returned as x-request-id: it links what this request
      // stores to the logs and to what the client sees
      const requestId = getTraceId() || randomUUID()
      const orgId = getOrganisationId(request)
      const client = getClient(request)
      const current = await findOwnMovement(version, request.db, {
        movementId,
        orgId,
        cancelledMessage: `Movement ${movementId} has already been cancelled`
      })

      const { revision } = await recordRequest(
        request.mongoClient,
        request.db,
        version.requests,
        storedRequestOf(request, { requestId, orgId, client }),
        (session) =>
          movements.cancelMovementRecord(
            request.db,
            current,
            { requestId, reason: reasonOf(request) },
            { session }
          )
      )

      logger.info(
        { movementId, revision },
        `Successfully cancelled waste movement ${movementId}`
      )
      request.app.journey = [{ movementId }]

      return h
        .response()
        .code(HTTP_STATUS.NO_CONTENT)
        .header('x-request-id', requestId)
        .message('Successfully cancelled a waste movement')
    } catch (error) {
      return handleBetaRouteError(error)
    }
  }
})
