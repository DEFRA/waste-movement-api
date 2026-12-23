import { betaHandler } from '#/common/beta-handler.js'
import { hashPayload } from '#/common/data/payload.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { findCurrentRequest, toMeta } from './current-request.js'
import { findOwnCollection } from './find-own-collection.js'

// Stores the request and the Collection's next revision, both or neither:
// a 409, storing nothing, when another request changed it first
const storeUpdate = (version, record, { db, requestId, reason, current }) =>
  record((session) =>
    version.collections.updateCollectionRecord(
      db,
      current,
      { requestId, reason },
      { session }
    )
  )

export const updateCollection = (version) => ({
  method: 'PUT',
  path: '/movements/{movementId}/collection',
  options: {
    description: 'Correct the Collection for a Movement',
    notes:
      'Replaces the whole Collection, validated as `POST /movements/{movementId}/collection` is, giving the reason in an `x-reason` header. The same data again changes nothing.',
    app: { journeyStep: 'collection-updated' },
    validate: {
      headers: validateReasonHeader(version.validators),
      params: version.validators.request('collection/movement-id-params'),
      payload: version.validators.request('collection/collection')
    },
    response: {
      status: {
        200: version.validators.response(
          'collection/update-collection-response'
        )
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { movementId } = request.params
    const { logger } = version

    const current = await findOwnCollection(version, request.db, {
      movementId,
      orgId
    })
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      'collection',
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
          reason: reasonOf(request),
          current
        })

    if (isUnchanged) {
      logger.info(
        { movementId },
        `The Collection for Movement ${movementId} is unchanged, so not stored again`
      )
    } else {
      logger.info(
        { movementId, revision: updated.revision },
        `Successfully updated the waste movement collection for movement ${movementId} to revision ${updated.revision}`
      )
    }

    return respond(
      { movementId },
      {
        message: 'Successfully updated a waste movement collection',
        journey: [{ movementId }],
        meta: toMeta(updated)
      }
    )
  })
})
