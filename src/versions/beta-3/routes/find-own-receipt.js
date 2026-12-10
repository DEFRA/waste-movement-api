import { notFound } from '@hapi/boom'

/**
 * A Receipt's journey: logged against each delivered Movement, or the
 * Delivery alone when it has none (an undocumented Receipt's).
 *
 * @param {string[]} movementIds
 * @param {string} deliveryId
 * @returns {{ movementId?: string, deliveryId: string }[]}
 */
export const receiptJourney = (movementIds, deliveryId) =>
  movementIds.length > 0
    ? movementIds.map((movementId) => ({ movementId, deliveryId }))
    : [{ deliveryId }]

/**
 * The stored Receipt a request is for: the Delivery's, recorded by the
 * organisation, of the kind its route serves. A Receipt recorded against a
 * Delivery is at `/deliveries/{deliveryId}/receipt`, and an undocumented one,
 * whose empty Delivery has no Movements, at `/receipts/{deliveryId}`: either
 * route reports the other's exactly as an ID that has never been issued, a
 * 404, as it does another organisation's Receipt, so no one can learn which
 * IDs exist. Cancelling a Receipt removes it, so a cancelled one is as if
 * none had been recorded: a 404 saying so when the organisation recorded the
 * Delivery, and the same 404 as an unknown ID when it didn't.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ deliveryId: string, orgId: string, undocumented: boolean }} lookup -
 * `undocumented` for the `/receipts/{deliveryId}` routes
 * @returns {Promise<{ receipt: object, movementIds: string[] }>} the stored
 * document, and the Movements its Delivery delivered (none when undocumented)
 */
export const findOwnReceipt = async (
  { logger, deliveries, receipts },
  db,
  { deliveryId, orgId, undocumented }
) => {
  const notRecognised = () =>
    notFound(`Delivery ID not recognised: ${deliveryId}`)

  const delivery = await deliveries.findDeliverySummary(db, deliveryId)
  if (!delivery) {
    throw notRecognised()
  }

  if ((delivery.movementIds.length === 0) !== undocumented) {
    logger.info(
      { deliveryId },
      `Delivery ${deliveryId} is ${undocumented ? 'not ' : ''}an undocumented Receipt's, so its Receipt isn't served here`
    )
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
