import { notFound } from '@hapi/boom'
import { betaHandler } from '#/common/beta-handler.js'
import { insertOnce } from '#/common/data/insert-once.js'
import { toMeta } from './current-request.js'

// Stores the request and the Movement's Collection, once: the same request
// again succeeds without storing anything, a different one is a 409. Returns
// the stored Collection
const storeCollection = (
  version,
  record,
  { db, orgId, requestId, payload, movementId }
) =>
  insertOnce(version.logger, {
    insert: () =>
      record((session) =>
        version.collections.createCollectionRecord(
          db,
          { movementId, orgId, requestId },
          { session }
        )
      ),
    findStored: () => version.collections.findCollectionRecord(db, movementId),
    findRequest: (storedRequestId) =>
      version.requests.findRequestRecord(db, storedRequestId),
    request: { orgId, payload },
    conflictMessage: `A collection has already been recorded for movement ID: ${movementId}`,
    context: { movementId }
  })

export const recordCollection = (version) => ({
  method: 'POST',
  path: '/movements/{movementId}/collection',
  options: {
    description: 'Record the Collection for a Movement',
    notes:
      'Records the Collection for the given Movement. A Movement is collected once: the same request again succeeds without storing anything, and a different second Collection is a 409.',
    app: { journeyStep: 'collection-recorded' },
    validate: {
      payload: version.validators.request('collection/collection'),
      params: version.validators.request('collection/movement-id-params')
    },
    response: {
      status: {
        201: version.validators.response(
          'collection/record-collection-response'
        )
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { movementId } = request.params

    const movementRecord = await version.movements.getMovementRecord(
      request.db,
      movementId
    )

    if (!movementRecord) {
      throw notFound('movementId not found')
    }

    const collection = await storeCollection(version, record, {
      db: request.db,
      orgId,
      requestId,
      payload: request.payload,
      movementId
    })

    version.logger.info(
      { movementId },
      `Successfully created waste movement collection for movement ${movementId}`
    )

    return respond(
      { movementId },
      {
        message: 'Successfully created a waste movement collection',
        journey: [{ movementId }],
        meta: toMeta(collection)
      }
    )
  })
})
