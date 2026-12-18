import { notFound } from '@hapi/boom'
import { MissingRequestError } from '#/common/data/insert-once.js'
import { fromPayload } from '#/common/data/payload.js'
import { WASTE_TYPE } from '../checks/waste-type.js'
import {
  bodyAtRevision,
  latestBody,
  optional,
  toReceipt,
  toWasteItem
} from './movement-journey.js'

export const COLLECTION_STATUS = {
  CONFIRMED: 'CONFIRMED',
  PLANNED: 'PLANNED'
}

const isHazardousItem = ({ classification }) =>
  classification.hazardous?.isPresent === true

// The consignment note as given, code or reason for none: only a hazardous
// Delivery shows it
const consignmentNoteOf = (wasteType, consignmentNote) =>
  wasteType === WASTE_TYPE.HAZARDOUS && consignmentNote
    ? { consignmentNote }
    : {}

const specialHandlingOf = (created, collected) => {
  const requirements = {
    ...optional('atCreation', created.specialHandlingRequirements),
    ...optional('atCollection', collected?.specialHandlingRequirements)
  }

  return Object.keys(requirements).length === 0
    ? {}
    : { specialHandlingRequirements: requirements }
}

/**
 * One Movement of a Delivery, with nothing that identifies it or a party or
 * place: its collection, confirmed or planned, its special handling
 * requirements from creation and from collection, and its waste items as
 * created or last corrected. A cancelled Movement is as it was when
 * cancelled.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string} movementId
 * @param {string} wasteType - the Delivery's
 */
const findDeliveredMovement = async (version, db, movementId, wasteType) => {
  const [movement, collection] = await Promise.all([
    version.movements.getMovementRecord(db, movementId),
    version.collections.findCollectionRecord(db, movementId)
  ])

  // A Delivery is only recorded for Movements that exist, so this is our fault
  if (!movement) {
    const error = new Error(`Delivered Movement is missing`)
    version.logger.error({ movementId }, error.message)
    throw error
  }

  const [created, collected] = await Promise.all([
    // A cancelled Movement's current revision has no body: the one before
    // has its last
    bodyAtRevision(version, db, {
      entityType: 'movement',
      entityId: movement._id,
      revision: movement.isCancelled ? movement.revision - 1 : movement.revision
    }),
    collection ? latestBody(version, db, 'collection', collection) : undefined
  ])

  return {
    collection: collected
      ? {
          status: COLLECTION_STATUS.CONFIRMED,
          collectionDateTime: collected.collectionDateTime
        }
      : {
          status: COLLECTION_STATUS.PLANNED,
          collectionDateTime: created.collectionDateTime
        },
    ...specialHandlingOf(created, collected),
    wasteItems: created.wasteItems.map(toWasteItem),
    ...consignmentNoteOf(wasteType, created.consignmentNote)
  }
}

/**
 * A Delivery recorded by `POST /deliveries`, its Movements in the order they
 * were delivered in, which never changes.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {object} delivery - the stored document
 */
const toDeliveryDetails = async (version, db, delivery) => {
  const { deliveryId, wasteType, movementIds, requestId } = delivery

  const [request, movements, receipt] = await Promise.all([
    version.requests.findRequestRecord(db, requestId),
    Promise.all(
      movementIds.map((movementId) =>
        findDeliveredMovement(version, db, movementId, wasteType)
      )
    ),
    version.receipts.findReceiptRecord(db, deliveryId)
  ])

  if (!request) {
    const error = new MissingRequestError(requestId)
    version.logger.error({ deliveryId }, error.message)
    throw error
  }

  return {
    deliveryId,
    wasteType,
    deliveryDateTime: fromPayload(request.payload).deliveryDateTime,
    movements,
    ...(receipt
      ? {
          receipt: toReceipt(await latestBody(version, db, 'receipt', receipt))
        }
      : {})
  }
}

/**
 * Waste received with no Delivery ID, by `POST /receipts`: its waste items
 * as one group, each with how it was treated, as it has no Delivery or
 * Movements.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string} deliveryId - its undocumented receipt ID
 * @param {object} undocumentedReceipt - the stored document
 */
const toUndocumentedDeliveryDetails = async (
  version,
  db,
  deliveryId,
  undocumentedReceipt
) => {
  const received = await latestBody(
    version,
    db,
    'undocumented-receipt',
    undocumentedReceipt
  )
  const wasteType = received.wasteItems.some(isHazardousItem)
    ? WASTE_TYPE.HAZARDOUS
    : WASTE_TYPE.NON_HAZARDOUS

  return {
    deliveryId,
    wasteType,
    movements: [
      {
        wasteItems: received.wasteItems.map(
          ({ classification, physicalDetails, treatments }) => ({
            classification,
            physicalDetails,
            treatments
          })
        ),
        ...consignmentNoteOf(wasteType, received.consignmentNote)
      }
    ],
    receipt: { receiptDateTime: received.receiptDateTime }
  }
}

/**
 * A Delivery, for any organisation, without the Movement IDs or anything
 * that identifies a party or a place: when it was delivered, the waste from
 * each Movement as a group of its own, and its Receipt.
 * Movement, Delivery and undocumented receipt IDs are minted from one
 * sequence, so an ID that is no Delivery's is looked up as waste received
 * with no Delivery ID. An ID that is neither is a 404, as for
 * `POST /deliveries/{deliveryId}/receipt`.
 *
 * @param {object} version
 * @param {import('mongodb').Db} db
 * @param {string} deliveryId
 * @returns {Promise<object>} the `data` of `GET /info/delivery-details/{deliveryId}`
 */
export const findDeliveryDetails = async (version, db, deliveryId) => {
  const delivery = await version.deliveries.findDeliveryRecord(db, deliveryId)
  if (delivery) {
    return toDeliveryDetails(version, db, delivery)
  }

  const undocumentedReceipt =
    await version.undocumentedReceipts.findUndocumentedReceiptRecord(
      db,
      deliveryId
    )
  if (undocumentedReceipt) {
    return toUndocumentedDeliveryDetails(
      version,
      db,
      deliveryId,
      undocumentedReceipt
    )
  }

  throw notFound(`No delivery exists with delivery ID: ${deliveryId}`)
}
