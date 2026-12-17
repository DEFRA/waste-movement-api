import { betaHandler } from '#/common/beta-handler.js'
import { validateNoPayload } from '#/common/validation/no-payload.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import {
  findOwnUndocumentedReceipt,
  undocumentedReceiptJourney
} from './find-own-undocumented-receipt.js'

/**
 * `DELETE` an undocumented Receipt: cancels it, removing it but keeping its
 * request and history.
 */
export const cancelUndocumentedReceipt = (version) => ({
  method: 'DELETE',
  path: '/receipts/{undocumentedReceiptId}',
  options: {
    description: 'Cancel an undocumented receipt',
    notes:
      'Cancels the Receipt, giving the reason in an `x-reason` header. It is removed, keeping its request and history, so its `GET`, `PUT` and `DELETE` are then a 404, as for an ID never issued.',
    app: { journeyStep: 'undocumented-receipt-cancelled' },
    validate: {
      params: version.validators.request(
        'receipt/undocumented-receipt-id-params'
      ),
      headers: validateReasonHeader(version.validators),
      payload: validateNoPayload
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, requestId, record, respond } = context
    const { undocumentedReceiptId } = request.params
    const { logger, undocumentedReceipts } = version

    const current = await findOwnUndocumentedReceipt(version, request.db, {
      undocumentedReceiptId,
      orgId
    })

    const { revision } = await record((session) =>
      undocumentedReceipts.cancelUndocumentedReceiptRecord(
        request.db,
        current,
        { requestId, reason: reasonOf(request) },
        { session }
      )
    )

    logger.info(
      { undocumentedReceiptId, revision },
      `Successfully cancelled undocumented receipt ${undocumentedReceiptId}`
    )

    return respond(undefined, {
      message: 'Successfully cancelled an undocumented receipt',
      journey: undocumentedReceiptJourney(undocumentedReceiptId)
    })
  })
})
