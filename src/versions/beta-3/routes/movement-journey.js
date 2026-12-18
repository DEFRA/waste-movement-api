import { notFound } from '@hapi/boom'
import { ACTION } from '#/common/data/history-entry.js'
import { MissingRequestError } from '#/common/data/insert-once.js'
import { fromPayload } from '#/common/data/payload.js'

/**
 * The body a document had at one revision: that of the request its history
 * entry for the revision refers to. Not finding it is our fault, as an entry
 * and its request are written in one transaction, so a 500.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {{ entityType: string, entityId: import('mongodb').ObjectId, revision: number }} at
 * @returns {Promise<object>} the body
 */
export const bodyAtRevision = async (
  { logger, history, requests },
  db,
  { entityType, entityId, revision }
) => {
  const entry = await history.findRevisionEntry(
    db,
    entityType,
    entityId,
    revision
  )
  const request =
    entry && (await requests.findRequestRecord(db, entry.requestId))

  if (!request) {
    const error = new MissingRequestError(
      entry?.requestId ?? `of revision ${revision}`
    )
    logger.error({ entityType, revision }, error.message)
    throw error
  }

  return fromPayload(request.payload)
}

// A live document's latest body
export const latestBody = (version, db, entityType, document) =>
  bodyAtRevision(version, db, {
    entityType,
    entityId: document._id,
    revision: document.revision
  })

/**
 * The Collections or Receipts cancelled by `DELETE` requests to `path`, each
 * with its body as it was when cancelled. Cancelling removes the document, so
 * each is found from its cancellation request: the `cancelled` history entry
 * that request wrote names the removed document, and the entry for the
 * revision before it names the request holding its last body.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string} entityType - `collection` or `receipt`
 * @param {{ path: string, param: string, values: string[] }} target
 * @returns {Promise<{ body: object, cancelledAt: Date }[]>} oldest first
 */
const findCancelled = async (version, db, entityType, target) => {
  if (target.values.length === 0) {
    return []
  }

  const cancellations = await version.requests.findCancellationRequests(
    db,
    target
  )

  return Promise.all(
    cancellations.map(async ({ requestId }) => {
      // A DELETE is only stored with the entry it wrote, in one transaction
      const entries = await version.history.findRequestHistory(db, requestId)
      const entry = entries.find(
        (candidate) =>
          candidate.entityType === entityType &&
          candidate.action === ACTION.CANCELLED
      )

      const body = await bodyAtRevision(version, db, {
        entityType,
        entityId: entry.entityId,
        revision: entry.revision - 1
      })

      return { body, cancelledAt: entry.createdAt }
    })
  )
}

export const optional = (name, value) =>
  value === undefined ? {} : { [name]: value }

export const toWasteItem = ({ classification, physicalDetails }) => ({
  classification,
  physicalDetails
})

const toCollection = ({
  collectionDateTime,
  isDutyOfCareConfirmed,
  specialHandlingRequirements
}) => ({
  collectionDateTime,
  isDutyOfCareConfirmed,
  ...optional('specialHandlingRequirements', specialHandlingRequirements)
})

export const toReceipt = ({
  receiptDateTime,
  physicalDetails,
  treatments
}) => ({
  receiptDateTime,
  physicalDetails,
  treatments
})

/**
 * The Movement's Deliveries, each with when it was delivered, from the
 * request that recorded it. One request can record several, so each request
 * is read once.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string} movementId
 */
const findDeliveries = async (version, db, movementId) => {
  const deliveries = await version.deliveries.findMovementDeliveries(
    db,
    movementId
  )

  const requestIds = [...new Set(deliveries.map(({ requestId }) => requestId))]
  const bodies = new Map(
    await Promise.all(
      requestIds.map(async (requestId) => {
        const request = await version.requests.findRequestRecord(db, requestId)
        if (!request) {
          const error = new MissingRequestError(requestId)
          version.logger.error({ movementId }, error.message)
          throw error
        }
        return [requestId, fromPayload(request.payload)]
      })
    )
  )

  return deliveries.map(({ deliveryId, wasteType, movementIds, requestId }) => {
    return {
      deliveryId,
      wasteType,
      deliveryDateTime: bodies.get(requestId).deliveryDateTime,
      // Not the other Movements' IDs: only how many there were
      movementCount: movementIds.length - 1
    }
  })
}

/**
 * A Movement's whole journey, as far as it has gone, for any organisation:
 * from its creation, its Collection, the Deliveries it was in and their
 * Receipts, including those cancelled. A cancelled Movement is returned as
 * any other, as it was when cancelled. An ID that has not been issued is a 404.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string} movementId
 * @returns {Promise<object>} the `data` of `GET /info/movement-details/{movementId}`
 */
export const findMovementJourney = async (version, db, movementId) => {
  const { apiVersion, movements, collections, receipts } = version

  const movement = await movements.getMovementRecord(db, movementId)
  if (!movement) {
    throw notFound(`Movement ID not recognised: ${movementId}`)
  }

  // A cancelled Movement's current revision is its cancellation, whose
  // request has no body: the one before has its last
  const created = await bodyAtRevision(version, db, {
    entityType: 'movement',
    entityId: movement._id,
    revision: movement.isCancelled ? movement.revision - 1 : movement.revision
  })

  const [collection, cancelledCollections, deliveries] = await Promise.all([
    collections.findCollectionRecord(db, movementId),
    findCancelled(version, db, 'collection', {
      path: `/${apiVersion}/movements/{movementId}/collection`,
      param: 'movementId',
      values: [movementId]
    }),
    findDeliveries(version, db, movementId)
  ])

  const deliveryIds = [
    ...new Set(deliveries.map(({ deliveryId }) => deliveryId))
  ]
  const [liveReceipts, cancelledReceipts] = await Promise.all([
    deliveryIds.length === 0
      ? []
      : receipts.findReceiptRecords(db, deliveryIds),
    findCancelled(version, db, 'receipt', {
      path: `/${apiVersion}/deliveries/{deliveryId}/receipt`,
      param: 'deliveryId',
      values: deliveryIds
    })
  ])
  // A Movement delivered more than once can have a Receipt per Delivery: the
  // latest recorded is its Receipt
  const receipt = liveReceipts.at(-1)

  return {
    movementId,
    isCancelled: movement.isCancelled,
    collectionDateTime: created.collectionDateTime,
    ...optional(
      'specialHandlingRequirements',
      created.specialHandlingRequirements
    ),
    wasteItems: created.wasteItems.map(toWasteItem),
    ...(created.consignmentNote?.code
      ? { consignmentNote: { code: created.consignmentNote.code } }
      : {}),
    ...(collection
      ? {
          collection: toCollection(
            await latestBody(version, db, 'collection', collection)
          )
        }
      : {}),
    cancelledCollections: cancelledCollections.map(({ body, cancelledAt }) => ({
      ...toCollection(body),
      cancelledDateTime: cancelledAt.toISOString()
    })),
    deliveries,
    ...(receipt
      ? {
          receipt: toReceipt(await latestBody(version, db, 'receipt', receipt))
        }
      : {}),
    cancelledReceipts: cancelledReceipts.map(({ body, cancelledAt }) => ({
      ...toReceipt(body),
      cancelledDateTime: cancelledAt.toISOString()
    }))
  }
}
