import { betaHandler } from '#/common/beta-handler.js'
import { createDeliveryId } from '#/common/http/waste-tracking.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import {
  emptyIsNotProvided,
  notInFuture
} from '#/common/validation/date-time-checks.js'
import { wasteReferenceDataChecks } from '../checks/waste-reference-data-checks.js'

const receiptDateTime = ['receiptDateTime']

// The request, its empty Delivery and its Receipt are stored together or not
// at all, so a failure can't leave a Delivery without its Receipt. Both refer to
// the request. Finding the request already stored is a 500.
const storeUndocumentedReceipt = (
  version,
  record,
  { db, orgId, requestId, payload, deliveryId }
) =>
  record(async (session) => {
    await version.deliveries.createUndocumentedDeliveryRecord(
      db,
      { deliveryId, orgId, requestId, payload },
      { session }
    )
    await version.receipts.createReceiptRecord(
      db,
      { deliveryId, orgId, requestId },
      { session }
    )
  })

export const recordReceiptUndocumented = (version) => ({
  method: 'POST',
  path: '/receipts',
  options: {
    description: 'Record receipt of undocumented waste',
    notes:
      'Fallback for recording receipt with no prior Delivery, e.g. waste received with no movement ' +
      'trail. Not linked to any Movement; `reasonForNoDeliveryId` must explain why. Creates an empty Delivery behind ' +
      'the scenes and returns its Delivery ID, so the Receipt stays addressable.',
    app: { journeyStep: 'undocumented-receipt-recorded' },
    validate: {
      payload: withPayloadChecks(
        version.validators.request('receipt/receipt-undocumented'),
        wasteReferenceDataChecks,
        emptyIsNotProvided(receiptDateTime),
        notInFuture(receiptDateTime)
      )
    },
    response: {
      status: {
        201: version.validators.response(
          'receipt/record-receipt-undocumented-response'
        )
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const deliveryId = await createDeliveryId()

    await storeUndocumentedReceipt(version, record, {
      db: request.db,
      orgId,
      requestId,
      payload: request.payload,
      deliveryId
    })

    version.logger.info(
      { deliveryId },
      `Successfully recorded an undocumented receipt, created delivery ${deliveryId}`
    )

    return respond(
      { deliveryId },
      {
        message: 'Successfully recorded an undocumented receipt',
        journey: [{ deliveryId }]
      }
    )
  })
})
