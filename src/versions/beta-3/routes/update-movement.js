import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { getTraceId } from '@defra/hapi-tracing'
import { hashPayload } from '#/common/data/payload.js'
import { recordRequest } from '#/common/data/record-request.js'
import { storedRequestOf } from '#/common/stored-request.js'
import { getClient } from '#/common/client.js'
import { getOrganisationId } from '#/common/organisation.js'
import { handleBetaRouteError } from '#/common/route-errors.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { wasteReferenceDataChecks } from '../checks/waste-reference-data-checks.js'
import { findCurrentRequest, findOwnMovement } from './find-own-movement.js'

// Stores the request and the Movement's next revision, both or neither:
// a 409, storing nothing, when another request changed it first
const storeUpdate = (version, request, { requestId, orgId, client, current }) =>
  recordRequest(
    request.mongoClient,
    request.db,
    version.requests,
    storedRequestOf(request, { requestId, orgId, client }),
    (session) =>
      version.movements.updateMovementRecord(
        request.db,
        current,
        { requestId, payload: request.payload, reason: reasonOf(request) },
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
  handler: async (request, h) => {
    const { movementId } = request.params
    const { logger } = version

    try {
      // The trace ID, returned as x-request-id: it links what this request
      // stores to the logs and to what the client sees
      const requestId = getTraceId() || randomUUID()
      const orgId = getOrganisationId(request)
      const client = getClient(request)
      const current = await findOwnMovement(version, request.db, {
        movementId,
        orgId,
        cancelledMessage: `Movement ${movementId} has been cancelled, so it can't be updated`
      })
      const currentRequest = await findCurrentRequest(
        version,
        request.db,
        current
      )

      // A retry of an update already made, or nothing changed: nothing to
      // store, so no new revision
      if (currentRequest.payloadHash === hashPayload(request.payload)) {
        logger.info(
          { movementId },
          `Movement ${movementId} is unchanged, so not stored again`
        )
      } else {
        const { revision } = await storeUpdate(version, request, {
          requestId,
          orgId,
          client,
          current
        })
        logger.info(
          { movementId, revision },
          `Successfully updated waste movement ${movementId} to revision ${revision}`
        )
      }
      request.app.journey = [{ movementId }]

      return h
        .response({ data: null, validation: { warnings: [] } })
        .code(HTTP_STATUS.OK)
        .header('x-request-id', requestId)
        .message('Successfully updated a waste movement')
    } catch (error) {
      return handleBetaRouteError(error)
    }
  }
})
