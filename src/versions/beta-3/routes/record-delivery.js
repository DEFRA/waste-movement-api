import { badRequest } from '@hapi/boom'
import { betaHandler } from '#/common/beta-handler.js'
import { createDeliveryId } from '#/common/http/waste-tracking.js'
import { WASTE_TYPE } from '../checks/waste-type.js'
import { toMeta } from './current-request.js'

/**
 * Looks up the submitted Movements, by ID. Any organisation can deliver a
 * Movement, and a cancelled one can still be delivered. An unknown one
 * rejects the whole request, as does a hazardous one, which is delivered on
 * its own with `POST /movements/{movementId}/haz-delivery`.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string[]} movementIds - deduplicated
 */
const checkDeliverableMovements = async (
  { logger, movements },
  db,
  movementIds
) => {
  const found = await movements.findMovements(db, movementIds)
  const movementsById = new Map(
    found.map((movement) => [movement.movementId, movement])
  )

  const missingMovementIds = movementIds.filter(
    (movementId) => !movementsById.has(movementId)
  )
  if (missingMovementIds.length > 0) {
    const message = `Movement ID(s) not recognised: ${missingMovementIds.join(', ')}`
    logger.error({ movementIds, missingMovementIds }, message)

    throw badRequest(message)
  }

  const hazardousIds = movementIds.filter(
    (movementId) => movementsById.get(movementId).isHazardous
  )
  if (hazardousIds.length > 0) {
    const message = `Hazardous Movement(s) must be delivered individually: ${hazardousIds.join(', ')}`
    logger.error({ movementIds, hazardousIds }, message)

    throw badRequest(message)
  }
}

export const recordDelivery = (version) => ({
  method: 'POST',
  path: '/deliveries',
  options: {
    description: 'Record a Delivery of non-hazardous Movements',
    notes:
      'Records one Delivery of one or more non-hazardous Movements, under a new Delivery ID. A Movement ID listed twice is delivered once. An unknown Movement is a 400, as is a hazardous one: deliver each with `POST /movements/{movementId}/haz-delivery` instead.',
    app: { journeyStep: 'delivery-recorded' },
    validate: {
      payload: version.validators.request('delivery/record-delivery-request')
    },
    response: {
      status: {
        201: version.validators.response('delivery/record-delivery-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { logger, deliveries } = version
    // A Movement ID submitted twice is only delivered once.
    const movementIds = [...new Set(request.payload.movementIds)]

    await checkDeliverableMovements(version, request.db, movementIds)

    const deliveryId = await createDeliveryId()

    // The request and its Delivery are stored together. Finding the request
    // already stored, or the minted ID taken, is a 500.
    const delivery = await record((session) =>
      deliveries.createDeliveryRecord(
        request.db,
        { orgId, requestId },
        { deliveryId, movementIds, wasteType: WASTE_TYPE.NON_HAZARDOUS },
        { session }
      )
    )

    logger.info(
      { deliveryId },
      `Successfully recorded delivery with id ${deliveryId}`
    )

    return respond(
      { deliveryId },
      {
        message: 'Successfully recorded a delivery',
        journey: movementIds.map((movementId) => ({ movementId, deliveryId })),
        meta: toMeta(delivery)
      }
    )
  })
})
