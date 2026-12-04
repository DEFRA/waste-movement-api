import { randomUUID } from 'node:crypto'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { getTraceId } from '@defra/hapi-tracing'
import { notFound } from '@hapi/boom'
import { insertOnce } from '#/common/data/insert-once.js'
import { recordRequest } from '#/common/data/record-request.js'
import { storedRequestOf } from '#/common/stored-request.js'
import { getClient } from '#/common/client.js'
import { getOrganisationId } from '#/common/organisation.js'
import { handleBetaRouteError } from '#/common/route-errors.js'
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
  request,
  { requestId, orgId, client, deliveryId }
) =>
  insertOnce(version.logger, {
    insert: () =>
      recordRequest(
        request.mongoClient,
        request.db,
        version.requests,
        storedRequestOf(request, { requestId, orgId, client }),
        (session) =>
          version.receipts.createReceiptRecord(
            request.db,
            { deliveryId, orgId, requestId },
            { session }
          )
      ),
    findStored: () =>
      version.receipts.findReceiptRecord(request.db, deliveryId),
    findRequest: (storedRequestId) =>
      version.requests.findRequestRecord(request.db, storedRequestId),
    request: { orgId, payload: request.payload },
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
        version.validators.request('receipt/record-receipt-request'),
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
  handler: async (request, h) => {
    const { deliveryId } = request.params

    try {
      // The trace ID, returned as x-request-id: it links what this request
      // stores to the logs and to what the client sees
      const requestId = getTraceId() || randomUUID()
      const orgId = getOrganisationId(request)
      const client = getClient(request)
      const movementIds = await version.deliveries.findDeliveryMovementIds(
        request.db,
        deliveryId
      )

      if (!movementIds) {
        const message = `No delivery exists with delivery ID: ${deliveryId}`
        version.logger.error({ deliveryId }, message)

        return notFound(message)
      }

      await storeReceipt(version, request, {
        requestId,
        orgId,
        client,
        deliveryId
      })

      version.logger.info(
        { deliveryId },
        `Successfully recorded receipt for delivery ${deliveryId}`
      )
      request.app.journey = receiptJourney(movementIds, deliveryId)

      return h
        .response({ data: { deliveryId }, validation: { warnings: [] } })
        .code(HTTP_STATUS.CREATED)
        .header('x-request-id', requestId)
        .message('Successfully recorded a receipt')
    } catch (error) {
      return handleBetaRouteError(error)
    }
  }
})
