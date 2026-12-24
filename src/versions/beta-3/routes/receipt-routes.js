import { betaHandler } from '#/common/beta-handler.js'
import { fromPayload, hashPayload } from '#/common/data/payload.js'
import { validateNoPayload } from '#/common/validation/no-payload.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import {
  emptyIsNotProvided,
  notInFuture
} from '#/common/validation/date-time-checks.js'
import { findCurrentRequest, toMeta } from './current-request.js'
import { deliveryMovementIds } from './find-own-delivery.js'
import { findOwnReceipt, receiptJourney } from './find-own-receipt.js'

// The `GET`, `PUT` and `DELETE` of a Receipt recorded against a Delivery. An
// undocumented Receipt has its own, at `/receipts/{undocumentedReceiptId}`.
const path = '/deliveries/{deliveryId}/receipt'

const receiptDateTime = ['receiptDateTime']

const commonOptions = (version) => ({
  validate: {
    params: version.validators.request('receipt/delivery-id-params')
  },
  // So a rejected change is logged against the delivered Movements too
  app: {
    findDeliveryMovementIds: deliveryMovementIds(version)
  }
})

const lookupFor = (request, orgId) => ({
  deliveryId: request.params.deliveryId,
  orgId
})

/**
 * `GET` a Receipt: its latest body, in the shape `PUT` accepts, with its
 * revision and when it was last changed.
 */
export const getReceipt = (version) => ({
  method: 'GET',
  path,
  options: {
    description: 'Get a receipt',
    notes:
      'Returns the latest version of a receipt the organisation recorded, in the shape `PUT` accepts, with its revision and when it was last changed. Another organisation’s Receipt is a 404, as for an ID that has not been issued; a Delivery of the organisation’s with none recorded, or whose Receipt was cancelled, is a 404 saying none has been recorded.',
    validate: commonOptions(version).validate,
    response: {
      status: {
        200: version.validators.response('receipt/get-receipt-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, respond } = context

    const { receipt } = await findOwnReceipt(
      version,
      request.db,
      lookupFor(request, orgId)
    )
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      'receipt',
      receipt
    )

    return respond(fromPayload(currentRequest.payload), {
      meta: toMeta(receipt)
    })
  })
})

/**
 * `PUT` a Receipt: replaces its whole body, as a new revision, unless it's
 * the body it already has.
 */
export const updateReceipt = (version) => {
  const { validate, app } = commonOptions(version)

  return {
    method: 'PUT',
    path,
    options: {
      description: 'Correct a receipt',
      notes:
        'Replaces the whole Receipt, validated as `POST /deliveries/{deliveryId}/receipt` is, giving the reason in an `x-reason` header. The same data again changes nothing.',
      app: { ...app, journeyStep: 'receipt-updated' },
      validate: {
        ...validate,
        headers: validateReasonHeader(version.validators),
        payload: withPayloadChecks(
          version.validators.request('receipt/receipt'),
          emptyIsNotProvided(receiptDateTime),
          notInFuture(receiptDateTime)
        )
      },
      response: {
        status: {
          200: version.validators.response('receipt/update-receipt-response')
        }
      }
    },
    handler: betaHandler(version, async (context) => {
      const { request, orgId, requestId, record, respond } = context
      const { deliveryId } = request.params
      const { logger, receipts } = version

      const { receipt: current, movementIds } = await findOwnReceipt(
        version,
        request.db,
        lookupFor(request, orgId)
      )
      const currentRequest = await findCurrentRequest(
        version,
        request.db,
        'receipt',
        current
      )

      // A retry of an update already made, or nothing changed: nothing to
      // store, so no new revision, and the meta is the current one's
      const isUnchanged =
        currentRequest.payloadHash === hashPayload(request.payload)
      // Stores the request and the Receipt's next revision, both or
      // neither: a 409, storing nothing, when another request changed it
      // first
      const updated = isUnchanged
        ? current
        : await record((session) =>
            receipts.updateReceiptRecord(
              request.db,
              current,
              { requestId, reason: reasonOf(request) },
              { session }
            )
          )

      if (isUnchanged) {
        logger.info(
          { deliveryId },
          `The Receipt for Delivery ${deliveryId} is unchanged, so not stored again`
        )
      } else {
        logger.info(
          { deliveryId, revision: updated.revision },
          `Successfully updated a receipt for delivery ${deliveryId} to revision ${updated.revision}`
        )
      }

      return respond(
        { deliveryId },
        {
          message: 'Successfully updated a receipt',
          journey: receiptJourney(movementIds, deliveryId),
          meta: toMeta(updated)
        }
      )
    })
  }
}

/**
 * `DELETE` a Receipt: cancels it, removing it but keeping its request and
 * history. Its Delivery is untouched.
 */
export const cancelReceipt = (version) => {
  const { validate, app } = commonOptions(version)

  return {
    method: 'DELETE',
    path,
    options: {
      description: 'Cancel a receipt',
      notes:
        'Cancels the Receipt, giving the reason in an `x-reason` header. It is removed, keeping its request and history, so its `GET`, `PUT` and `DELETE` are then a 404, as if none had been recorded.',
      app: { ...app, journeyStep: 'receipt-cancelled' },
      validate: {
        ...validate,
        headers: validateReasonHeader(version.validators),
        payload: validateNoPayload
      }
    },
    handler: betaHandler(version, async (context) => {
      const { request, orgId, requestId, record, respond } = context
      const { deliveryId } = request.params
      const { logger, receipts } = version

      const { receipt: current, movementIds } = await findOwnReceipt(
        version,
        request.db,
        lookupFor(request, orgId)
      )

      const { revision } = await record((session) =>
        receipts.cancelReceiptRecord(
          request.db,
          current,
          { requestId, reason: reasonOf(request) },
          { session }
        )
      )

      logger.info(
        { deliveryId, revision },
        `Successfully cancelled a receipt for delivery ${deliveryId}`
      )

      return respond(undefined, {
        message: 'Successfully cancelled a receipt',
        journey: receiptJourney(movementIds, deliveryId)
      })
    })
  }
}
