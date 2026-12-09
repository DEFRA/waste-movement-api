import { betaHandler } from '#/common/beta-handler.js'
import { validateNoPayload } from '#/common/validation/no-payload.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { findOwnCollection } from './find-own-collection.js'

export const cancelCollection = (version) => ({
  method: 'DELETE',
  path: '/movements/{movementId}/collection',
  options: {
    description: 'Cancel the Collection for a Movement',
    notes:
      'Cancels the Collection, giving the reason in an `x-reason` header. It is removed, keeping its history, so a new Collection can be recorded for the Movement; until then its `GET`, `PUT` and `DELETE` are a 410.',
    app: { journeyStep: 'collection-cancelled' },
    validate: {
      headers: validateReasonHeader(version.validators),
      params: version.validators.request('collection/movement-id-params'),
      payload: validateNoPayload
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { movementId } = request.params
    const { logger, collections } = version

    const current = await findOwnCollection(version, request.db, {
      movementId,
      orgId,
      path: request.route.path,
      cancelledMessage: `The Collection for Movement ${movementId} has already been cancelled`
    })

    const { revision } = await record((session) =>
      collections.cancelCollectionRecord(
        request.db,
        current,
        { requestId, reason: reasonOf(request) },
        { session }
      )
    )

    logger.info(
      { movementId, revision },
      `Successfully cancelled the waste movement collection for movement ${movementId}`
    )

    return respond(undefined, {
      message: 'Successfully cancelled a waste movement collection',
      journey: [{ movementId }]
    })
  })
})
