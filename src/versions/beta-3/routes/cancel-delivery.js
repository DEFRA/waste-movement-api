import { conflict } from '@hapi/boom'
import { betaHandler } from '#/common/beta-handler.js'
import { validateNoPayload } from '#/common/validation/no-payload.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { WASTE_TYPE } from '../checks/waste-type.js'
import {
  deliveryJourney,
  deliveryMovementIds,
  findOwnDelivery
} from './find-own-delivery.js'

export const cancelDelivery = (version) => ({
  method: 'DELETE',
  path: '/deliveries/{deliveryId}',
  options: {
    description: 'Cancel a Delivery',
    notes:
      'Cancels a non-hazardous Delivery, giving the reason in an `x-reason` header. Nothing is deleted: the Delivery is kept with its history, but can no longer be read or cancelled (a 410), and its Receipt is untouched. A hazardous Delivery can’t be cancelled: a 409.',
    app: {
      journeyStep: 'delivery-cancelled',
      // So a rejected cancellation is logged against the delivered Movements
      findDeliveryMovementIds: deliveryMovementIds(version)
    },
    validate: {
      headers: validateReasonHeader(version.validators),
      params: version.validators.request('receipt/delivery-id-params'),
      payload: validateNoPayload
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { deliveryId } = request.params
    const { logger, deliveries } = version

    // Decided from the stored Delivery, by its waste type
    const current = await findOwnDelivery(version, request.db, {
      deliveryId,
      orgId,
      cancelledMessage: `Delivery ${deliveryId} has already been cancelled`
    })

    if (current.wasteType === WASTE_TYPE.HAZARDOUS) {
      throw conflict(
        `Delivery ${deliveryId} is hazardous and cannot be cancelled`
      )
    }

    const { revision } = await record((session) =>
      deliveries.cancelDeliveryRecord(
        request.db,
        current,
        { requestId, reason: reasonOf(request) },
        { session }
      )
    )

    logger.info(
      { deliveryId, revision },
      `Successfully cancelled delivery ${deliveryId}`
    )

    return respond(undefined, {
      message: 'Successfully cancelled a delivery',
      journey: deliveryJourney(current)
    })
  })
})
