import path from 'node:path'
import { loadDataSchemas } from '#/common/data/data-schemas.js'
import { entityStore } from '#/common/data/entity-store.js'
import { documentStore } from '#/common/data/document-store.js'
import { requestStore } from '#/common/data/request-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { versionedCollections } from '#/common/data/versioned-collections.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { openApiRoute } from '#/common/openapi/openapi-route.js'
import { DATA_GENERATION } from './data/generation.js'
import { collectionData } from './data/collections.js'
import { deliveryData } from './data/deliveries.js'
import { historyData } from './data/history.js'
import { movementData } from './data/movements.js'
import { receiptData } from './data/receipts.js'
import { requestData } from './data/requests.js'
import { undocumentedReceiptData } from './data/undocumented-receipts.js'
import { cancelCollection } from './routes/cancel-collection.js'
import { cancelDelivery } from './routes/cancel-delivery.js'
import { cancelMovement } from './routes/cancel-movement.js'
import { createMovement } from './routes/create-movement.js'
import { getCollection } from './routes/get-collection.js'
import { getDelivery } from './routes/get-delivery.js'
import { getDeliveryDetails } from './routes/get-delivery-details.js'
import { getMovement } from './routes/get-movement.js'
import { getMovementDetails } from './routes/get-movement-details.js'
import { recordCollection } from './routes/record-collection.js'
import { recordDelivery } from './routes/record-delivery.js'
import { recordHazDelivery } from './routes/record-haz-delivery.js'
import { recordReceipt } from './routes/record-receipt.js'
import { recordUndocumentedReceipt } from './routes/record-undocumented-receipt.js'
import {
  cancelReceipt,
  getReceipt,
  updateReceipt
} from './routes/receipt-routes.js'
import { cancelUndocumentedReceipt } from './routes/cancel-undocumented-receipt.js'
import { getUndocumentedReceipt } from './routes/get-undocumented-receipt.js'
import { updateUndocumentedReceipt } from './routes/update-undocumented-receipt.js'
import { updateCollection } from './routes/update-collection.js'
import { updateMovement } from './routes/update-movement.js'
import { validators } from './schemas/validators.js'

const apiVersion = 'beta-3'
// Names this version's collections, e.g. collectionName('movements') is
// `beta-3-g<N>-movements`.
export const collectionName = versionedCollections(apiVersion, DATA_GENERATION)

// The stored shape of each entity: see data/schemas/README.md
export const dataSchemas = loadDataSchemas(
  path.join(import.meta.dirname, 'data', 'schemas')
)

const logger = createLogger({ apiVersion })

// Every change to an entity, as a user's action, written by entityStore (see
// history-entry.js)
const history = documentStore(
  collectionName('history'),
  dataSchemas.history,
  logger
)

// Every write goes through one of these: see entityStore and requestStore.
// An entity's writes also write its history entries.
const store = (name, entityType, dataSchema) =>
  entityStore(collectionName(name), dataSchema, logger, {
    entityType,
    history
  })

/**
 * Everything the routes need from this version. Its data access objects are
 * the ones the handlers call, so tests can spy on their functions.
 */
export const version = {
  apiVersion,
  logger,
  validators,
  requests: requestData(
    requestStore(collectionName('requests'), dataSchemas.request, logger)
  ),
  history: historyData(history),
  movements: movementData(store('movements', 'movement', dataSchemas.movement)),
  collections: collectionData(
    store('collections', 'collection', dataSchemas.collection)
  ),
  deliveries: deliveryData(
    store('deliveries', 'delivery', dataSchemas.delivery)
  ),
  receipts: receiptData(store('receipts', 'receipt', dataSchemas.receipt)),
  undocumentedReceipts: undocumentedReceiptData(
    store(
      'undocumented-receipts',
      'undocumented-receipt',
      dataSchemas['undocumented-receipt']
    )
  )
}

// GET /openapi.json: the spec, bundled now, so one that can't be bundled
// stops the service from starting. Exported for scripts/publish-specs.js,
// which publishes the same bytes from CI
export const getOpenApi = openApiRoute(
  path.join(import.meta.dirname, 'schemas', 'openapi.json')
)

const routes = [
  createMovement,
  getMovement,
  updateMovement,
  cancelMovement,
  recordCollection,
  getCollection,
  updateCollection,
  cancelCollection,
  recordDelivery,
  recordHazDelivery,
  getDelivery,
  cancelDelivery,
  recordReceipt,
  getReceipt,
  updateReceipt,
  cancelReceipt,
  recordUndocumentedReceipt,
  getUndocumentedReceipt,
  updateUndocumentedReceipt,
  cancelUndocumentedReceipt,
  getMovementDetails,
  getDeliveryDetails,
  getOpenApi
]

/**
 * The beta-3 API, registered under the `/beta-3` prefix (see router.js).
 * Needs the mongodb plugin registered first.
 */
export const beta3 = {
  plugin: {
    name: apiVersion,
    dependencies: ['mongodb'],
    register: async (server) => {
      // In every instance: safe to run from several at once
      await syncDataSchemas(
        server.db,
        [
          version.requests,
          version.history,
          version.movements,
          version.collections,
          version.deliveries,
          version.receipts,
          version.undocumentedReceipts
        ],
        version.logger
      )

      server.route(routes.map((route) => route(version)))
    }
  }
}
