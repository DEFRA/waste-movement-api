import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { getTraceId } from '@defra/hapi-tracing'
import Boom from '@hapi/boom'
import { fromPayload, hashPayload } from '#/common/data/payload.js'
import { getClient } from '#/common/client.js'
import { getOrganisationId } from '#/common/organisation.js'
import { handleBetaRouteError } from '#/common/route-errors.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import {
  REASON_HEADER,
  changesNeedingReason,
  validateReasonHeader
} from '../checks/reason-for-change.js'
import { wasteReferenceDataChecks } from '../checks/waste-reference-data-checks.js'
import { findOwnMovement } from './find-own-movement.js'

/**
 * An update changing something that needs a reason, sent without one: a
 * 400 reporting each part changed.
 */
const reasonRequired = (details) => {
  const boomError = Boom.badRequest(details.map((d) => d.message).join('. '))
  boomError.details = details
  return boomError
}

const toResponseBody = ({ movementId, revision }) => ({
  data: { movementId, revision },
  validation: { warnings: [] }
})

export const updateMovement = (version) => ({
  method: 'PUT',
  path: '/movements/{movementId}',
  options: {
    description: 'Update a Movement',
    notes:
      'Replaces the whole Movement with a new version, validated as `POST /movements` is. A change to a waste item’s classification or physical details, or to the supporting references, special handling requirements or brokers or dealers, needs an `x-reason` header. The same data again changes nothing.',
    app: { journeyStep: 'movement-updated' },
    validate: {
      headers: validateReasonHeader({ isRequired: false }),
      params: version.validators.request('common/movement-id-params'),
      payload: withPayloadChecks(
        version.validators.request('creation/create-movement-request'),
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
    const { logger, movements } = version

    try {
      const requestId = getTraceId() || randomUUID()
      const orgId = getOrganisationId(request)
      const client = getClient(request)
      const reason = request.headers[REASON_HEADER] ?? null
      const current = await findOwnMovement(version, request.db, {
        movementId,
        orgId,
        cancelledMessage: `Movement ${movementId} has been cancelled, so it can't be updated`
      })

      // A retry of an update already made, or nothing changed: nothing
      // to store, so no new version
      let stored = current
      if (current.payloadHash === hashPayload(request.payload)) {
        logger.info(
          { movementId },
          `Movement ${movementId} is unchanged, so not stored again`
        )
      } else {
        const needingReason = changesNeedingReason(
          fromPayload(current.payload),
          request.payload
        )
        if (needingReason.length > 0 && reason === null) {
          throw reasonRequired(needingReason)
        }

        stored = await movements.updateMovementRecord(
          request.db,
          request.mongoClient,
          current,
          {
            orgId,
            ...client,
            requestId,
            payload: request.payload,
            reasonForChange: reason
          }
        )
        logger.info(
          { movementId, revision: stored.revision },
          `Successfully updated waste movement ${movementId} to revision ${stored.revision}`
        )
      }
      request.app.journey = [{ movementId }]

      return h
        .response(toResponseBody(stored))
        .code(HTTP_STATUS.OK)
        .header('x-request-id', requestId)
        .message('Successfully updated a waste movement')
    } catch (error) {
      return handleBetaRouteError(error)
    }
  }
})
