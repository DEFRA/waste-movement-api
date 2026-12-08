import { notFound } from '@hapi/boom'
import { betaHandler } from '#/common/beta-handler.js'
import { insertOnce } from '#/common/data/insert-once.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import {
  emptyIsNotProvided,
  notInFuture
} from '#/common/validation/date-time-checks.js'

const receiptDateTime = ['receiptDateTime']

// Stores the request and the Delivery's Receipt, once: the same request again
// succeeds without storing anything, a different one is a 409
const storeReceipt = (
  version,
  record,
  { db, orgId, requestId, payload, deliveryId }
) =>
  insertOnce(version.logger, {
    insert: () =>
      record((session) =>
        version.receipts.createReceiptRecord(
          db,
          { deliveryId, orgId, requestId },
          { session }
        )
      ),
    findStored: () => version.receipts.findReceiptRecord(db, deliveryId),
    findRequest: (storedRequestId) =>
      version.requests.findRequestRecord(db, storedRequestId),
    request: { orgId, payload },
    conflictMessage: `A receipt has already been recorded for delivery ID: ${deliveryId}`,
    context: { deliveryId }
  })

// Logged against each delivered Movement, or the Delivery alone when it has
// none (an undocumented Receipt's)
const receiptJourney = (movementIds, deliveryId) =>
  movementIds.length > 0
    ? movementIds.map((movementId) => ({ movementId, deliveryId }))
    : [{ deliveryId }]

export const recordReceipt = (version) => ({
  method: 'POST',
  path: '/deliveries/{deliveryId}/receipt',
  options: {
    description: 'Record receipt of waste against a Delivery',
    notes:
      'Records receipt of the waste delivered under the given Delivery. A Delivery is received once: the same request again succeeds without storing anything, and a different second receipt is a 409.',
    app: {
      journeyStep: 'receipt-recorded',
      // So a rejected receipt is logged against the delivered Movements too
      findDeliveryMovementIds: (db, deliveryId) =>
        version.deliveries.findDeliveryMovementIds(db, deliveryId)
    },
    validate: {
      payload: withPayloadChecks(
        version.validators.request('receipt/receipt'),
        emptyIsNotProvided(receiptDateTime),
        notInFuture(receiptDateTime)
      ),
      params: version.validators.request('receipt/delivery-id-params')
    },
    response: {
      status: {
        201: version.validators.response('receipt/record-receipt-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { deliveryId } = request.params

    const movementIds = await version.deliveries.findDeliveryMovementIds(
      request.db,
      deliveryId
    )

    if (!movementIds) {
      const message = `No delivery exists with delivery ID: ${deliveryId}`
      version.logger.error({ deliveryId }, message)

      throw notFound(message)
    }

    await storeReceipt(version, record, {
      db: request.db,
      orgId,
      requestId,
      payload: request.payload,
      deliveryId
    })

    version.logger.info(
      { deliveryId },
      `Successfully recorded receipt for delivery ${deliveryId}`
    )

    return respond(
      { deliveryId },
      {
        message: 'Successfully recorded a receipt',
        journey: receiptJourney(movementIds, deliveryId)
      }
    )
  })
})
