import { betaHandler } from '#/common/beta-handler.js'
import { createUndocumentedReceiptId } from '#/common/http/waste-tracking.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import {
  emptyIsNotProvided,
  notInFuture
} from '#/common/validation/date-time-checks.js'
import { wasteReferenceDataChecks } from '../checks/waste-reference-data-checks.js'
import { undocumentedReceiptJourney } from './find-own-undocumented-receipt.js'
import { toMeta } from './current-request.js'

const receiptDateTime = ['receiptDateTime']

/**
 * An undocumented Receipt's body, validated the same way by its `POST` and
 * its `PUT`.
 *
 * @param {object} version
 */
export const undocumentedReceiptPayload = (version) =>
  withPayloadChecks(
    version.validators.request('receipt/undocumented-receipt'),
    wasteReferenceDataChecks,
    emptyIsNotProvided(receiptDateTime),
    notInFuture(receiptDateTime)
  )

export const recordUndocumentedReceipt = (version) => ({
  method: 'POST',
  path: '/receipts',
  options: {
    description: 'Record receipt of undocumented waste',
    notes:
      'Fallback for recording receipt with no prior Delivery, e.g. waste received with no movement ' +
      'trail. Not linked to any Movement or Delivery; `reasonForNoDeliveryId` must explain why. Returns ' +
      'a new undocumented receipt ID, by which the Receipt is then read, corrected and cancelled.',
    app: { journeyStep: 'undocumented-receipt-recorded' },
    validate: {
      payload: undocumentedReceiptPayload(version)
    },
    response: {
      status: {
        201: version.validators.response(
          'receipt/record-undocumented-receipt-response'
        )
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const undocumentedReceiptId = await createUndocumentedReceiptId()

    // The request and the Receipt are stored together or not at all. A
    // minted ID is new, so finding it already stored is a 500.
    const undocumentedReceipt = await record((session) =>
      version.undocumentedReceipts.createUndocumentedReceiptRecord(
        request.db,
        { undocumentedReceiptId, orgId, requestId },
        { session }
      )
    )

    version.logger.info(
      { undocumentedReceiptId },
      `Successfully recorded undocumented receipt ${undocumentedReceiptId}`
    )

    return respond(
      { undocumentedReceiptId },
      {
        message: 'Successfully recorded an undocumented receipt',
        journey: undocumentedReceiptJourney(undocumentedReceiptId),
        meta: toMeta(undocumentedReceipt)
      }
    )
  })
})
