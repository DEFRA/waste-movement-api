import { betaHandler } from '#/common/beta-handler.js'
import { findMovementJourney } from './movement-journey.js'

export const getMovementDetails = (version) => ({
  method: 'GET',
  path: '/info/movement-details/{movementId}',
  options: {
    description: 'Get the details of a Movement’s journey',
    notes:
      'Returns a summary of a Movement’s whole journey to any authenticated user, whichever organisation recorded it: the planned collection and waste items from its creation, its Collection, the Deliveries it was in and their Receipt, and any Collections and Receipts that were cancelled. A cancelled Movement is returned as usual, marked `isCancelled`. An ID that has not been issued is a 404.',
    validate: {
      params: version.validators.request('collection/movement-id-params')
    },
    response: {
      status: {
        200: version.validators.response('info/get-movement-details-response')
      }
    }
  },
  handler: betaHandler(version, async ({ request, respond }) => {
    const data = await findMovementJourney(
      version,
      request.db,
      request.params.movementId
    )

    return respond(data)
  })
})
