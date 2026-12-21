import { betaHandler } from '#/common/beta-handler.js'
import { fromPayload } from '#/common/data/payload.js'
import { findCurrentRequest, toMeta } from './current-request.js'
import { findOwnDelivery } from './find-own-delivery.js'

export const getDelivery = (version) => ({
  method: 'GET',
  path: '/deliveries/{deliveryId}',
  options: {
    description: 'Get a Delivery',
    notes:
      'Returns the details the organisation submitted for a Delivery, with its Delivery ID, the Movements it delivered and their waste type, and its revision and when it was last changed. Another organisation’s Delivery is a 404, as for an ID that has not been issued, and a cancelled one is a 410.',
    validate: {
      params: version.validators.request('receipt/delivery-id-params')
    },
    response: {
      status: {
        200: version.validators.response('delivery/get-delivery-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, respond } = context
    const { deliveryId } = request.params

    const delivery = await findOwnDelivery(version, request.db, {
      deliveryId,
      orgId,
      cancelledMessage: `Delivery ${deliveryId} has been cancelled`
    })
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      'delivery',
      delivery
    )

    // The stored movementIds, not the body's, which may list one twice
    return respond(
      {
        ...fromPayload(currentRequest.payload),
        deliveryId,
        movementIds: delivery.movementIds,
        wasteType: delivery.wasteType
      },
      { meta: toMeta(delivery) }
    )
  })
})
