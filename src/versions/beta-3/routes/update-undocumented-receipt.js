import { betaHandler } from '#/common/beta-handler.js'
import { hashPayload } from '#/common/data/payload.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { findCurrentRequest, toMeta } from './current-request.js'
import {
  findOwnUndocumentedReceipt,
  undocumentedReceiptJourney
} from './find-own-undocumented-receipt.js'
import { undocumentedReceiptPayload } from './record-undocumented-receipt.js'

/**
 * `PUT` an undocumented Receipt: replaces its whole body, as a new revision,
 * unless it's the body it already has.
 */
export const updateUndocumentedReceipt = (version) => ({
  method: 'PUT',
  path: '/receipts/{undocumentedReceiptId}',
  options: {
    description: 'Correct an undocumented receipt',
    notes:
      'Replaces the whole Receipt, validated as `POST /receipts` is, giving the reason in an `x-reason` header. The same data again changes nothing.',
    app: { journeyStep: 'undocumented-receipt-updated' },
    validate: {
      params: version.validators.request(
        'receipt/undocumented-receipt-id-params'
      ),
      headers: validateReasonHeader(version.validators),
      payload: undocumentedReceiptPayload(version)
    },
    response: {
      status: {
        200: version.validators.response(
          'receipt/update-undocumented-receipt-response'
        )
      }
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
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      'undocumented-receipt',
      current
    )

    // A retry of an update already made, or nothing changed: nothing to
    // store, so no new revision, and the meta is the current one's
    const isUnchanged =
      currentRequest.payloadHash === hashPayload(request.payload)
    // Stores the request and the next revision, both or neither: a 409,
    // storing nothing, when another request changed it first
    const updated = isUnchanged
      ? current
      : await record((session) =>
          undocumentedReceipts.updateUndocumentedReceiptRecord(
            request.db,
            current,
            { requestId, reason: reasonOf(request) },
            { session }
          )
        )

    if (isUnchanged) {
      logger.info(
        { undocumentedReceiptId },
        `Undocumented receipt ${undocumentedReceiptId} is unchanged, so not stored again`
      )
    } else {
      logger.info(
        { undocumentedReceiptId, revision: updated.revision },
        `Successfully updated undocumented receipt ${undocumentedReceiptId} to revision ${updated.revision}`
      )
    }

    return respond(
      { undocumentedReceiptId },
      {
        message: 'Successfully updated an undocumented receipt',
        journey: undocumentedReceiptJourney(undocumentedReceiptId),
        meta: toMeta(updated)
      }
    )
  })
})
