import { notFound, resourceGone } from '@hapi/boom'

/**
 * The stored Movement a request is for. Another organisation's Movement is
 * reported exactly as an ID that has never been issued, a 404, so no one can
 * learn which IDs exist. A cancelled Movement is a 410: it can't be read,
 * updated or cancelled again.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ movementId: string, orgId: string, cancelledMessage: string }} lookup -
 * `cancelledMessage` is the 410's detail
 * @returns {Promise<object>} the stored document
 */
export const findOwnMovement = async (
  { logger, movements },
  db,
  { movementId, orgId, cancelledMessage }
) => {
  const movement = await movements.getMovementRecord(db, movementId)

  if (movement?.orgId !== orgId) {
    if (movement) {
      logger.info(
        { movementId },
        `Movement ${movementId} was created by another organisation`
      )
    }
    throw notFound(`Movement ID not recognised: ${movementId}`)
  }

  if (movement.isCancelled) {
    throw resourceGone(cancelledMessage)
  }

  return movement
}
