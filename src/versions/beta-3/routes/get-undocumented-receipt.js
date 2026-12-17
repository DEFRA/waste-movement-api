import { betaHandler } from '#/common/beta-handler.js'
import { fromPayload } from '#/common/data/payload.js'
import { findCurrentRequest, toMeta } from './current-request.js'
import { findOwnUndocumentedReceipt } from './find-own-undocumented-receipt.js'

/**
 * `GET` an undocumented Receipt: its latest body, in the shape `PUT` accepts,
 * with its revision and when it was last changed.
 */
export const getUndocumentedReceipt = (version) => ({
  method: 'GET',
  path: '/receipts/{undocumentedReceiptId}',
  options: {
    description: 'Get an undocumented receipt',
    notes:
      'Returns the latest version of an undocumented Receipt the organisation recorded, in the shape `PUT` accepts, with its revision and when it was last changed. One never recorded, cancelled, or recorded by another organisation is the same 404.',
    validate: {
      params: version.validators.request(
        'receipt/undocumented-receipt-id-params'
      )
    },
    response: {
      status: {
        200: version.validators.response(
          'receipt/get-undocumented-receipt-response'
        )
      }
    }
  },
  handler: betaHandler(version, async ({ request, orgId, respond }) => {
    const undocumentedReceipt = await findOwnUndocumentedReceipt(
      version,
      request.db,
      { undocumentedReceiptId: request.params.undocumentedReceiptId, orgId }
    )
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      'undocumented-receipt',
      undocumentedReceipt
    )

    return respond(fromPayload(currentRequest.payload), {
      meta: toMeta(undocumentedReceipt)
    })
  })
})
