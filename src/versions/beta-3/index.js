import path from 'node:path'
import { loadDataSchemas } from '#/common/data/data-schemas.js'
import { entityStore } from '#/common/data/entity-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { versionedCollections } from '#/common/data/versioned-collections.js'
import { createLogger } from '#/common/helpers/logging/logger.js'
import { DATA_GENERATION } from './data/generation.js'
import { collectionData } from './data/collections.js'
import { deliveryData } from './data/deliveries.js'
import { movementData } from './data/movements.js'
import { receiptData } from './data/receipts.js'
import { cancelMovement } from './routes/cancel-movement.js'
import { createMovement } from './routes/create-movement.js'
import { getMovement } from './routes/get-movement.js'
import { recordCollection } from './routes/record-collection.js'
import { recordDelivery } from './routes/record-delivery.js'
import { recordReceipt } from './routes/record-receipt.js'
import { recordReceiptUndocumented } from './routes/record-receipt-undocumented.js'
import { updateMovement } from './routes/update-movement.js'
import { validators } from './schemas/validators.js'

const apiVersion = 'beta-3'
// Names this version's collections, e.g. collectionName('movements') is
// `beta-3-g3-movements`.
export const collectionName = versionedCollections(apiVersion, DATA_GENERATION)

// The stored shape of each entity: see data/schemas/README.md
export const dataSchemas = loadDataSchemas(
  path.join(import.meta.dirname, 'data', 'schemas')
)

const logger = createLogger({ apiVersion })

// Every write goes through one of these: see entityStore
const store = (name, dataSchema) =>
  entityStore(collectionName(name), dataSchema, logger)

/**
 * Everything the routes need from this version. Its data access objects are
 * the ones the handlers call, so tests can spy on their functions.
 */
export const version = {
  apiVersion,
  logger,
  validators,
  movements: movementData(
    store('movements', dataSchemas.movement),
    store('movement-history', dataSchemas['movement-history'])
  ),
  collections: collectionData(store('collections', dataSchemas.collection)),
  deliveries: deliveryData(store('deliveries', dataSchemas.delivery)),
  receipts: receiptData(store('receipts', dataSchemas.receipt))
}

const routes = [
  createMovement,
  getMovement,
  updateMovement,
  cancelMovement,
  recordCollection,
  recordDelivery,
  recordReceipt,
  recordReceiptUndocumented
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
          version.movements,
          version.movements.history,
          version.collections,
          version.deliveries,
          version.receipts
        ],
        version.logger
      )

      server.route(routes.map((route) => route(version)))
    }
  }
}
