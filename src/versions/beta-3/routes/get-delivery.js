import { notFound } from '@hapi/boom'
import { betaHandler } from '#/common/beta-handler.js'
import { fromPayload } from '#/common/data/payload.js'
import { findCurrentRequest, toMeta } from './current-request.js'

/**
 * The stored Delivery a request is for: the latest the organisation recorded
 * with that ID. Another organisation's Delivery is reported exactly as an ID
 * that has never been issued, a 404, so no one can learn which IDs exist.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ deliveryId: string, orgId: string }} lookup
 * @returns {Promise<object>} the stored document
 */
const findOwnDelivery = async ({ deliveries }, db, { deliveryId, orgId }) => {
  const delivery = await deliveries.findOwnDeliveryRecord(db, deliveryId, orgId)

  if (delivery) {
    return delivery
  }
  throw notFound(`Delivery ID not recognised: ${deliveryId}`)
}

export const getDelivery = (version) => ({
  method: 'GET',
  path: '/deliveries/{deliveryId}',
  options: {
    description: 'Get a Delivery',
    notes:
      'Returns the details the organisation submitted for a Delivery, in the shape `POST /deliveries` accepts, with `movementIds` the Movements in this Delivery, and its revision and when it was last changed. Another organisation’s Delivery is a 404, as for an ID that has not been issued.',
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
      orgId
    })
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      'delivery',
      delivery
    )

    // One request can record several Deliveries: this one is of only some of
    // the Movements submitted
    return respond(
      {
        ...fromPayload(currentRequest.payload),
        movementIds: delivery.movementIds
      },
      { meta: toMeta(delivery) }
    )
  })
})
