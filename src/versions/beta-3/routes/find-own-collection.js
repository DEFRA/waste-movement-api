import { notFound, resourceGone } from '@hapi/boom'

/**
 * The stored Collection a request is for: the Movement's, recorded by the
 * organisation. Another organisation's Collection is reported exactly as an
 * ID that has never been issued, a 404, so no one can learn which IDs exist.
 * Cancelling a Collection removes it, so one the organisation cancelled, and
 * hasn't recorded again since, is found by the `DELETE` that cancelled it: a
 * 410. Otherwise it's a 404 saying none has been recorded when the
 * organisation created the Movement, and the same 404 as an unknown ID when
 * it didn't.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ movementId: string, orgId: string, path: string, cancelledMessage: string }} lookup -
 * `path` is the route's (its `GET`, `PUT` and `DELETE` share it), and
 * `cancelledMessage` is the 410's detail
 * @returns {Promise<object>} the stored document
 */
export const findOwnCollection = async (
  { logger, collections, movements, requests },
  db,
  { movementId, orgId, path, cancelledMessage }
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

  const cancellation = await requests.findMovementRequest(db, {
    orgId,
    method: 'DELETE',
    path,
    movementId
  })
  if (cancellation) {
    throw resourceGone(cancelledMessage)
  }

  const movement = await movements.getMovementRecord(db, movementId)
  if (movement?.orgId === orgId) {
    throw notFound(`No Collection has been recorded for Movement ${movementId}`)
  }
  throw notRecognised()
}
