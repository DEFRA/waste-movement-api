import { notFound } from '@hapi/boom'

/**
 * A Receipt's journey: logged against each Movement its Delivery delivered.
 *
 * @param {string[]} movementIds
 * @param {string} deliveryId
 * @returns {{ movementId: string, deliveryId: string }[]}
 */
export const receiptJourney = (movementIds, deliveryId) =>
  movementIds.map((movementId) => ({ movementId, deliveryId }))

/**
 * The stored Receipt a request to `/deliveries/{deliveryId}/receipt` is for:
 * the Delivery's, recorded by the organisation. Another organisation's
 * Receipt is reported exactly as an ID that has never been issued, a 404, so
 * no one can learn which IDs exist. Cancelling a Receipt removes it, so a
 * cancelled one is as if none had been recorded: a 404 saying so when the
 * organisation recorded the Delivery, and the same 404 as an unknown ID when
 * it didn't. An undocumented Receipt has no Delivery, so its ID is never
 * recognised here.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ deliveryId: string, orgId: string }} lookup
 * @returns {Promise<{ receipt: object, movementIds: string[] }>} the stored
 * document, and the Movements its Delivery delivered
 */
export const findOwnReceipt = async (
  { logger, deliveries, receipts },
  db,
  { deliveryId, orgId }
) => {
  const notRecognised = () =>
    notFound(`Delivery ID not recognised: ${deliveryId}`)

  const delivery = await deliveries.findDeliverySummary(db, deliveryId)
  if (!delivery) {
    throw notRecognised()
  }

  const receipt = await receipts.findReceiptRecord(db, deliveryId)

  if (receipt?.orgId === orgId) {
    return { receipt, movementIds: delivery.movementIds }
  }
  if (receipt) {
    logger.info(
      { deliveryId },
      `The Receipt for Delivery ${deliveryId} was recorded by another organisation`
    )
    throw notRecognised()
  }

  if (delivery.orgIds.includes(orgId)) {
    throw notFound(`No Receipt has been recorded for Delivery ${deliveryId}`)
  }
  throw notRecognised()
}
