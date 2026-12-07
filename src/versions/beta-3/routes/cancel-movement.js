import { betaHandler } from '#/common/beta-handler.js'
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
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { movementId } = request.params
    const { logger, movements } = version

    const current = await findOwnMovement(version, request.db, {
      movementId,
      orgId,
      cancelledMessage: `Movement ${movementId} has already been cancelled`
    })

    const { revision } = await record((session) =>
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

    return respond(undefined, {
      message: 'Successfully cancelled a waste movement',
      journey: [{ movementId }]
    })
  })
})
