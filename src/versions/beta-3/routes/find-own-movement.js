import { notFound } from '@hapi/boom'

/**
 * The stored Movement a request is for. Another organisation's Movement is
 * reported exactly as an ID that has never been issued, a 404, so no one can
 * learn which IDs exist.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ movementId: string, orgId: string }} lookup
 * @returns {Promise<object>} the stored document
 */
export const findOwnMovement = async (
  { logger, movements },
  db,
  { movementId, orgId }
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

  return movement
}
