import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { getTraceId } from '@defra/hapi-tracing'
import { insertWithRetry } from '#/common/data/insert-with-retry.js'
import { recordRequest } from '#/common/data/record-request.js'
import { createMovementId } from '#/common/http/waste-tracking.js'
import { getClient } from '#/common/client.js'
import { getOrganisationId } from '#/common/organisation.js'
import { handleBetaRouteError } from '#/common/route-errors.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import { wasteReferenceDataChecks } from '../checks/waste-reference-data-checks.js'

export const createMovement = (version) => ({
  method: 'POST',
  path: '/movements',
  options: {
    description: 'Create a Movement',
    app: { journeyStep: 'movement-created' },
    validate: {
      payload: withPayloadChecks(
        version.validators.request('creation/create-movement-request'),
        wasteReferenceDataChecks
      )
    },
    response: {
      status: {
        201: version.validators.response('creation/create-movement-response')
      }
    }
  },
  handler: async (request, h) => {
    try {
      // The trace ID, returned as x-request-id: it links what this request
      // stores to the logs and to what the client sees
      const requestId = getTraceId() || randomUUID()
      const orgId = getOrganisationId(request)
      const client = getClient(request)
      const movementId = await createMovementId()

      // A retry finding the request stored is an earlier attempt that
      // committed; the first attempt finding it stored is a 500, e.g. the
      // movementId minted twice, or the request sent again with its trace ID
      await insertWithRetry(
        version.logger,
        () =>
          recordRequest(
            request.mongoClient,
            request.db,
            version.requests,
            { requestId, orgId, ...client, payload: request.payload },
            (session) =>
              version.movements.createMovementRecord(
                request.db,
                { movementId, orgId, requestId, payload: request.payload },
                { session }
              )
          ),
        { movementId }
      )

      version.logger.info(
        { movementId },
        `Successfully created waste movement with id ${movementId}`
      )
      request.app.journey = [{ movementId }]

      return h
        .response({ data: { movementId }, validation: { warnings: [] } })
        .code(HTTP_STATUS.CREATED)
        .header('x-request-id', requestId)
        .message('Successfully created a waste movement')
    } catch (error) {
      return handleBetaRouteError(error)
    }
  }
})
