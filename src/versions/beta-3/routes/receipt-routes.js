import { betaHandler } from '#/common/beta-handler.js'
import { fromPayload, hashPayload } from '#/common/data/payload.js'
import { validateNoPayload } from '#/common/validation/no-payload.js'
import { reasonOf, validateReasonHeader } from '#/common/validation/reason.js'
import { withPayloadChecks } from '#/common/validation/payload-checks.js'
import {
  emptyIsNotProvided,
  notInFuture
} from '#/common/validation/date-time-checks.js'
import { wasteReferenceDataChecks } from '../checks/waste-reference-data-checks.js'
import { findCurrentRequest, toMeta } from './current-request.js'
import { findOwnReceipt, receiptJourney } from './find-own-receipt.js'

/**
 * What differs between a Receipt recorded against a Delivery and an
 * undocumented one, for its `GET`, `PUT` and `DELETE`.
 *
 * @typedef {object} ReceiptKind
 * @property {string} path - the routes' path
 * @property {boolean} undocumented
 * @property {string} label - how the logs and notes name it
 * @property {string} journeyPrefix - before each journey step, e.g. `''` for
 * `receipt-updated`
 * @property {string} recordedBy - the `POST` that records it
 * @property {string} getResponse - the `GET`'s 200 schema
 * @property {string} updateResponse - the `PUT`'s 200 schema
 * @property {(version: object) => object} payload - the `PUT` body's
 * validation, as its `POST`'s
 */

const lookupFor = (kind, request, orgId) => ({
  deliveryId: request.params.deliveryId,
  orgId,
  undocumented: kind.undocumented
})

const commonOptions = (version) => ({
  validate: {
    params: version.validators.request('receipt/delivery-id-params')
  },
  // So a rejected change is logged against the delivered Movements too
  app: {
    findDeliveryMovementIds: (db, deliveryId) =>
      version.deliveries.findDeliveryMovementIds(db, deliveryId)
  }
})

/**
 * `GET` a Receipt: its latest body, in the shape `PUT` accepts, with its
 * revision and when it was last changed.
 *
 * @param {ReceiptKind} kind
 */
const getReceiptRoute = (kind) => (version) => ({
  method: 'GET',
  path: kind.path,
  options: {
    description: `Get ${kind.label}`,
    notes: `Returns the latest version of ${kind.label} the organisation recorded, in the shape \`PUT\` accepts, with its revision and when it was last changed. Another organisation’s Receipt, or one of the other kind, is a 404, as for an ID that has not been issued; a Delivery of the organisation’s with none recorded, or whose Receipt was cancelled, is a 404 saying none has been recorded.`,
    validate: commonOptions(version).validate,
    response: {
      status: { 200: version.validators.response(kind.getResponse) }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, respond } = context

    const { receipt } = await findOwnReceipt(
      version,
      request.db,
      lookupFor(kind, request, orgId)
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
 *
 * @param {ReceiptKind} kind
 */
const updateReceiptRoute = (kind) => (version) => {
  const { validate, app } = commonOptions(version)

  return {
    method: 'PUT',
    path: kind.path,
    options: {
      description: `Correct ${kind.label}`,
      notes: `Replaces the whole Receipt, validated as \`${kind.recordedBy}\` is, giving the reason in an \`x-reason\` header. The same data again changes nothing.`,
      app: { ...app, journeyStep: `${kind.journeyPrefix}receipt-updated` },
      validate: {
        ...validate,
        headers: validateReasonHeader(version.validators),
        payload: kind.payload(version)
      },
      response: {
        status: { 200: version.validators.response(kind.updateResponse) }
      }
    },
    handler: betaHandler(version, async (context) => {
      const { request, orgId, requestId, record, respond } = context
      const { deliveryId } = request.params
      const { logger, receipts } = version

      const { receipt: current, movementIds } = await findOwnReceipt(
        version,
        request.db,
        lookupFor(kind, request, orgId)
      )
      const currentRequest = await findCurrentRequest(
        version,
        request.db,
        'receipt',
        current
      )

      // A retry of an update already made, or nothing changed: nothing to
      // store, so no new revision
      if (currentRequest.payloadHash === hashPayload(request.payload)) {
        logger.info(
          { deliveryId },
          `The Receipt for Delivery ${deliveryId} is unchanged, so not stored again`
        )
      } else {
        // Stores the request and the Receipt's next revision, both or
        // neither: a 409, storing nothing, when another request changed it
        // first
        const { revision } = await record((session) =>
          receipts.updateReceiptRecord(
            request.db,
            current,
            { requestId, reason: reasonOf(request) },
            { session }
          )
        )
        logger.info(
          { deliveryId, revision },
          `Successfully updated ${kind.label} for delivery ${deliveryId} to revision ${revision}`
        )
      }

      return respond(null, {
        message: `Successfully updated ${kind.label}`,
        journey: receiptJourney(movementIds, deliveryId)
      })
    })
  }
}

/**
 * `DELETE` a Receipt: cancels it, removing it but keeping its request and
 * history. Its Delivery is untouched.
 *
 * @param {ReceiptKind} kind
 */
const cancelReceiptRoute = (kind) => (version) => {
  const { validate, app } = commonOptions(version)

  return {
    method: 'DELETE',
    path: kind.path,
    options: {
      description: `Cancel ${kind.label}`,
      notes: `Cancels the Receipt, giving the reason in an \`x-reason\` header. It is removed, keeping its request and history, so its \`GET\`, \`PUT\` and \`DELETE\` are then a 404, as if none had been recorded.`,
      app: { ...app, journeyStep: `${kind.journeyPrefix}receipt-cancelled` },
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
        lookupFor(kind, request, orgId)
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
        `Successfully cancelled ${kind.label} for delivery ${deliveryId}`
      )

      return respond(undefined, {
        message: `Successfully cancelled ${kind.label}`,
        journey: receiptJourney(movementIds, deliveryId)
      })
    })
  }
}

const receiptDateTime = ['receiptDateTime']

/** @type {ReceiptKind} A Receipt recorded against a Delivery */
const documented = {
  path: '/deliveries/{deliveryId}/receipt',
  undocumented: false,
  label: 'a receipt',
  journeyPrefix: '',
  recordedBy: 'POST /deliveries/{deliveryId}/receipt',
  getResponse: 'receipt/get-receipt-response',
  updateResponse: 'receipt/update-receipt-response',
  payload: (version) =>
    withPayloadChecks(
      version.validators.request('receipt/receipt'),
      emptyIsNotProvided(receiptDateTime),
      notInFuture(receiptDateTime)
    )
}

/** @type {ReceiptKind} A Receipt recorded with `POST /receipts` */
const undocumented = {
  path: '/receipts/{deliveryId}',
  undocumented: true,
  label: 'an undocumented receipt',
  journeyPrefix: 'undocumented-',
  recordedBy: 'POST /receipts',
  getResponse: 'receipt/get-receipt-undocumented-response',
  updateResponse: 'receipt/update-receipt-undocumented-response',
  payload: (version) =>
    withPayloadChecks(
      version.validators.request('receipt/receipt-undocumented'),
      wasteReferenceDataChecks,
      emptyIsNotProvided(receiptDateTime),
      notInFuture(receiptDateTime)
    )
}

export const getReceipt = getReceiptRoute(documented)
export const updateReceipt = updateReceiptRoute(documented)
export const cancelReceipt = cancelReceiptRoute(documented)

export const getReceiptUndocumented = getReceiptRoute(undocumented)
export const updateReceiptUndocumented = updateReceiptRoute(undocumented)
export const cancelReceiptUndocumented = cancelReceiptRoute(undocumented)
