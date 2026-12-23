import { badRequest, notFound, resourceGone } from '@hapi/boom'
import { betaHandler } from '#/common/beta-handler.js'
import { insertOnce } from '#/common/data/insert-once.js'
import { WASTE_TYPE } from '../checks/waste-type.js'
import { toMeta } from './current-request.js'

/**
 * The hazardous Movement to deliver. Any organisation can deliver it, but
 * not once it's cancelled: its Delivery would take the cancelled Movement's
 * ID.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string} movementId
 */
const checkHazardousMovement = async ({ movements }, db, movementId) => {
  const movement = await movements.getMovementRecord(db, movementId)

  if (!movement) {
    throw notFound(`Movement ID not recognised: ${movementId}`)
  }
  if (movement.isCancelled) {
    throw resourceGone(
      `Movement ${movementId} has been cancelled, so it can't be delivered`
    )
  }
  if (!movement.isHazardous) {
    throw badRequest(
      `Movement ${movementId} is not hazardous; record it with POST /deliveries`
    )
  }
}

// Stores the request and the Movement's Delivery, once, under the Movement
// ID: the same request again succeeds without storing anything, a different
// one, from any organisation, is a 409. Returns the stored Delivery
const storeHazDelivery = (
  version,
  record,
  { db, orgId, requestId, payload, movementId }
) =>
  insertOnce(version.logger, {
    insert: () =>
      record((session) =>
        version.deliveries.createDeliveryRecord(
          db,
          { orgId, requestId },
          {
            deliveryId: movementId,
            movementIds: [movementId],
            wasteType: WASTE_TYPE.HAZARDOUS
          },
          { session }
        )
      ),
    findStored: () => version.deliveries.findDeliveryRecord(db, movementId),
    findRequest: (storedRequestId) =>
      version.requests.findRequestRecord(db, storedRequestId),
    request: { orgId, payload },
    conflictMessage: `A delivery has already been recorded for movement ID: ${movementId}`,
    context: { movementId }
  })

export const recordHazDelivery = (version) => ({
  method: 'POST',
  path: '/movements/{movementId}/haz-delivery',
  options: {
    description: 'Record the Delivery of a hazardous Movement',
    notes:
      'Records the Delivery of one hazardous Movement, under its Movement ID. A Movement has one: the same request again succeeds without storing anything, and a different one is a 409. A non-hazardous Movement is a 400, and a cancelled one a 410.',
    app: { journeyStep: 'delivery-recorded' },
    validate: {
      payload: version.validators.request('delivery/haz-delivery'),
      params: version.validators.request('collection/movement-id-params')
    },
    response: {
      status: {
        201: version.validators.response('delivery/record-delivery-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { movementId } = request.params

    await checkHazardousMovement(version, request.db, movementId)

    const delivery = await storeHazDelivery(version, record, {
      db: request.db,
      orgId,
      requestId,
      payload: request.payload,
      movementId
    })

    version.logger.info(
      { movementId },
      `Successfully recorded hazardous delivery ${movementId}`
    )

    return respond(
      { deliveryId: movementId },
      {
        message: 'Successfully recorded a hazardous delivery',
        journey: [{ movementId, deliveryId: movementId }],
        meta: toMeta(delivery)
      }
    )
  })
})
