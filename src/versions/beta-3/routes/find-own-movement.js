import { notFound, resourceGone } from '@hapi/boom'
import { MissingRequestError } from '#/common/data/insert-once.js'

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

/**
 * The request that left a Movement as it is: the one its current revision's
 * history entry refers to, whose body is the Movement's latest. Not finding
 * it is our fault, as the two are written in one transaction, so a 500.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {object} movement - the stored document, not cancelled
 * @returns {Promise<object>} the stored request
 */
export const findCurrentRequest = async (
  { logger, history, requests },
  db,
  movement
) => {
  const entry = await history.findRevisionEntry(
    db,
    'movement',
    movement._id,
    movement.revision
  )
  const request =
    entry && (await requests.findRequestRecord(db, entry.requestId))

  if (!request) {
    const error = new MissingRequestError(
      entry?.requestId ?? `of revision ${movement.revision}`
    )
    logger.error(
      { movementId: movement.movementId, revision: movement.revision },
      error.message
    )
    throw error
  }

  return request
}
