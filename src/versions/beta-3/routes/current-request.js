import { MissingRequestError } from '#/common/data/insert-once.js'

/**
 * The request that left a document as it is: the one its current revision's
 * history entry refers to, whose body is the entity's latest. Not finding it
 * is our fault, as the two are written in one transaction, so a 500.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string} entityType - e.g. 'movement', as its history entries say
 * @param {{ _id: import('mongodb').ObjectId, revision: number, movementId: string }} document -
 * the stored document, not cancelled
 * @returns {Promise<object>} the stored request
 */
export const findCurrentRequest = async (
  { logger, history, requests },
  db,
  entityType,
  document
) => {
  const entry = await history.findRevisionEntry(
    db,
    entityType,
    document._id,
    document.revision
  )
  const request =
    entry && (await requests.findRequestRecord(db, entry.requestId))

  if (!request) {
    const error = new MissingRequestError(
      entry?.requestId ?? `of revision ${document.revision}`
    )
    logger.error(
      {
        entityType,
        movementId: document.movementId,
        revision: document.revision
      },
      error.message
    )
    throw error
  }

  return request
}

/**
 * A `GET`'s 200 meta: about the record its `data` came from.
 *
 * @param {{ revision: number, createdAt: Date, updatedAt: Date }} document -
 * the stored document
 * @returns {object}
 */
export const toMeta = ({ revision, createdAt, updatedAt }) => ({
  // The API counts from 1, the stored revision from 0
  revision: revision + 1,
  createdAt: createdAt.toISOString(),
  updatedAt: updatedAt.toISOString()
})
