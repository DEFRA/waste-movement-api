import { notFound } from '@hapi/boom'

/**
 * An undocumented Receipt's journey: logged against it alone, as it has no
 * Movement or Delivery.
 *
 * @param {string} undocumentedReceiptId
 * @returns {{ undocumentedReceiptId: string }[]}
 */
export const undocumentedReceiptJourney = (undocumentedReceiptId) => [
  { undocumentedReceiptId }
]

/**
 * The stored undocumented Receipt a request is for, recorded by the
 * organisation. One that was never recorded, was cancelled (and so removed),
 * or was recorded by another organisation is the same 404, so no one can
 * learn which IDs exist.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ undocumentedReceiptId: string, orgId: string }} lookup
 * @returns {Promise<object>} the stored document
 */
export const findOwnUndocumentedReceipt = async (
  { logger, undocumentedReceipts },
  db,
  { undocumentedReceiptId, orgId }
) => {
  const undocumentedReceipt =
    await undocumentedReceipts.findUndocumentedReceiptRecord(
      db,
      undocumentedReceiptId
    )

  if (undocumentedReceipt?.orgId === orgId) {
    return undocumentedReceipt
  }
  if (undocumentedReceipt) {
    logger.info(
      { undocumentedReceiptId },
      `Undocumented receipt ${undocumentedReceiptId} was recorded by another organisation`
    )
  }
  throw notFound(
    `Undocumented receipt ID not recognised: ${undocumentedReceiptId}`
  )
}
