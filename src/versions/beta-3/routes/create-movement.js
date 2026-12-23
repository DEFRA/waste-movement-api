import { betaHandler } from '#/common/beta-handler.js'
import { createMovementId } from '#/common/http/waste-tracking.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import { wasteReferenceDataChecks } from '../checks/waste-reference-data-checks.js'
import { toMeta } from './current-request.js'

export const createMovement = (version) => ({
  method: 'POST',
  path: '/movements',
  options: {
    description: 'Create a Movement',
    app: { journeyStep: 'movement-created' },
    validate: {
      payload: withPayloadChecks(
        version.validators.request('movement/movement'),
        wasteReferenceDataChecks
      )
    },
    response: {
      status: {
        201: version.validators.response('movement/create-movement-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const movementId = await createMovementId()

    // Finding the request or its movementId already stored is a 500: e.g.
    // the request sent again with its trace ID
    const movement = await record((session) =>
      version.movements.createMovementRecord(
        request.db,
        { movementId, orgId, requestId, payload: request.payload },
        { session }
      )
    )

    version.logger.info(
      { movementId },
      `Successfully created waste movement with id ${movementId}`
    )

    return respond(
      { movementId },
      {
        message: 'Successfully created a waste movement',
        journey: [{ movementId }],
        meta: toMeta(movement)
      }
    )
  })
})
