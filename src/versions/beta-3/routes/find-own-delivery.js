import { notFound, resourceGone } from '@hapi/boom'

/**
 * The stored Delivery a request is for, if the organisation recorded it.
 * Another organisation's Delivery is reported exactly as an ID that has
 * never been issued, a 404, so no one can learn which IDs exist. A cancelled
 * Delivery is a 410: it can't be read or cancelled again.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ deliveryId: string, orgId: string, cancelledMessage: string }} lookup -
 * `cancelledMessage` is the 410's detail
 * @returns {Promise<object>} the stored document
 */
export const findOwnDelivery = async (
  { deliveries },
  db,
  { deliveryId, orgId, cancelledMessage }
) => {
  const delivery = await deliveries.findOwnDeliveryRecord(db, deliveryId, orgId)

  if (!delivery) {
    throw notFound(`Delivery ID not recognised: ${deliveryId}`)
  }
  if (delivery.isCancelled) {
    throw resourceGone(cancelledMessage)
  }

  return delivery
}

/**
 * The Movements a Delivery delivered, for the journey logger to log a
 * rejected request against: null when no Delivery has the id.
 *
 * @param {object} version
 */
export const deliveryMovementIds =
  ({ deliveries }) =>
  async (db, deliveryId) =>
    (await deliveries.findDeliveryRecord(db, deliveryId))?.movementIds ?? null

/** The journey entries for a Delivery: one per Movement it delivered. */
export const deliveryJourney = ({ deliveryId, movementIds }) =>
  movementIds.map((movementId) => ({ movementId, deliveryId }))
