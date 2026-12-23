import { betaHandler } from '#/common/beta-handler.js'
import { hashPayload } from '#/common/data/payload.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { wasteReferenceDataChecks } from '../checks/waste-reference-data-checks.js'
import { findCurrentRequest, toMeta } from './current-request.js'
import { findOwnMovement } from './find-own-movement.js'

// Stores the request and the Movement's next revision, both or neither:
// a 409, storing nothing, when another request changed it first
const storeUpdate = (
  version,
  record,
  { db, requestId, payload, reason, current }
) =>
  record((session) =>
    version.movements.updateMovementRecord(
      db,
      current,
      { requestId, payload, reason },
      { session }
    )
  )

export const updateMovement = (version) => ({
  method: 'PUT',
  path: '/movements/{movementId}',
  options: {
    description: 'Update a Movement',
    notes:
      'Replaces the whole Movement, validated as `POST /movements` is, giving the reason in an `x-reason` header. The same data again changes nothing.',
    app: { journeyStep: 'movement-updated' },
    validate: {
      headers: validateReasonHeader(version.validators),
      params: version.validators.request('collection/movement-id-params'),
      payload: withPayloadChecks(
        version.validators.request('movement/movement'),
        wasteReferenceDataChecks
      )
    },
    response: {
      status: {
        200: version.validators.response('movement/update-movement-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { movementId } = request.params
    const { logger } = version

    const current = await findOwnMovement(version, request.db, {
      movementId,
      orgId,
      cancelledMessage: `Movement ${movementId} has been cancelled, so it can't be updated`
    })
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      'movement',
      current
    )

    // A retry of an update already made, or nothing changed: nothing to
    // store, so no new revision, and the meta is the current one's
    const isUnchanged =
      currentRequest.payloadHash === hashPayload(request.payload)
    const updated = isUnchanged
      ? current
      : await storeUpdate(version, record, {
          db: request.db,
          requestId,
          payload: request.payload,
          reason: reasonOf(request),
          current
        })

    if (isUnchanged) {
      logger.info(
        { movementId },
        `Movement ${movementId} is unchanged, so not stored again`
      )
    } else {
      logger.info(
        { movementId, revision: updated.revision },
        `Successfully updated waste movement ${movementId} to revision ${updated.revision}`
      )
    }

    return respond(
      { movementId },
      {
        message: 'Successfully updated a waste movement',
        journey: [{ movementId }],
        meta: toMeta(updated)
      }
    )
  })
})
