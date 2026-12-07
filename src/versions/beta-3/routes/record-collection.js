import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { getTraceId } from '@defra/hapi-tracing'
import { notFound } from '@hapi/boom'
import { insertOnce } from '#/common/data/insert-once.js'
import { recordRequest } from '#/common/data/record-request.js'
import { storedRequestOf } from '#/common/stored-request.js'
import { getClient } from '#/common/client.js'
import { getOrganisationId } from '#/common/organisation.js'
import { handleBetaRouteError } from '#/common/route-errors.js'

// Stores the request and the Movement's Collection, once: the same request
// again succeeds without storing anything, a different one is a 409
const storeCollection = (
  version,
  request,
  { requestId, orgId, client, movementId }
) =>
  insertOnce(version.logger, {
    insert: () =>
      recordRequest(
        request.mongoClient,
        request.db,
        version.requests,
        storedRequestOf(request, { requestId, orgId, client }),
        (session) =>
          version.collections.createCollectionRecord(
            request.db,
            { movementId, orgId, requestId },
            { session }
          )
      ),
    findStored: () =>
      version.collections.findCollectionRecord(request.db, movementId),
    findRequest: (storedRequestId) =>
      version.requests.findRequestRecord(request.db, storedRequestId),
    request: { orgId, payload: request.payload },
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
      payload: version.validators.request(
        'collection/record-collection-request'
      ),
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
  handler: async (request, h) => {
    const { movementId } = request.params

    try {
      // The trace ID, returned as x-request-id: it links what this request
      // stores to the logs and to what the client sees
      const requestId = getTraceId() || randomUUID()
      const orgId = getOrganisationId(request)
      const client = getClient(request)
      const movementRecord = await version.movements.getMovementRecord(
        request.db,
        movementId
      )

      if (!movementRecord) {
        return notFound('movementId not found')
      }

      await storeCollection(version, request, {
        requestId,
        orgId,
        client,
        movementId
      })

      version.logger.info(
        { movementId },
        `Successfully created waste movement collection for movement ${movementId}`
      )
      request.app.journey = [{ movementId }]

      return h
        .response({ data: null, validation: { warnings: [] } })
        .code(HTTP_STATUS.CREATED)
        .header('x-request-id', requestId)
        .message('Successfully created a waste movement collection')
    } catch (error) {
      return handleBetaRouteError(error)
    }
  }
})
