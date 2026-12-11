import { notFound } from '@hapi/boom'

/**
 * The stored Collection a request is for: the Movement's, recorded by the
 * organisation. Another organisation's Collection is reported exactly as an
 * ID that has never been issued, a 404, so no one can learn which IDs exist.
 * Cancelling a Collection removes it, so a cancelled one is as if none had
 * been recorded: a 404 saying so when the organisation created the Movement,
 * and the same 404 as an unknown ID when it didn't.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ movementId: string, orgId: string }} lookup
 * @returns {Promise<object>} the stored document
 */
export const findOwnCollection = async (
  { logger, collections, movements },
  db,
  { movementId, orgId }
) => {
  const notRecognised = () =>
    notFound(`Movement ID not recognised: ${movementId}`)

  const collection = await collections.findCollectionRecord(db, movementId)

  if (collection?.orgId === orgId) {
    return collection
  }
  if (collection) {
    logger.info(
      { movementId },
      `The Collection for Movement ${movementId} was recorded by another organisation`
    )
    throw notRecognised()
  }

  const movement = await movements.getMovementRecord(db, movementId)
  if (movement?.orgId === orgId) {
    throw notFound(`No Collection has been recorded for Movement ${movementId}`)
  }
  throw notRecognised()
}
