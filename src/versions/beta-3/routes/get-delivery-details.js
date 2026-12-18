import { betaHandler } from '#/common/beta-handler.js'
import { findDeliveryDetails } from './delivery-lookup.js'

export const getDeliveryDetails = (version) => ({
  method: 'GET',
  path: '/info/delivery-details/{deliveryId}',
  options: {
    description: 'Get the details of a Delivery',
    notes:
      'Returns a Delivery to any authenticated user, whichever organisation recorded it, without its Movement IDs or anything that identifies a party or a place: when it was delivered, the waste from each Movement as a group of its own, with its collection confirmed or planned and its special handling requirements, and its Receipt once received. Waste received with no Delivery ID is looked up by its undocumented receipt ID, as a single group. An ID that has not been issued is a 404.',
    validate: {
      params: version.validators.request('receipt/delivery-id-params')
    },
    response: {
      status: {
        200: version.validators.response('info/get-delivery-details-response')
      }
    }
  },
  handler: betaHandler(version, async ({ request, respond }) => {
    const data = await findDeliveryDetails(
      version,
      request.db,
      request.params.deliveryId
    )

    return respond(data)
  })
})
