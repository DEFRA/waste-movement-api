import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { withTransaction } from '#/common/data/with-transaction.js'
import { collectionName as versionCollectionName, version } from '../index.js'

const collectionName = versionCollectionName('receipts')

const { createReceiptRecord } = version.receipts

const record = {
  deliveryId: '25KMT4Z9',
  orgId: '57aed195-325e-45d5-b1fb-5f201e0324cf',
  requestId: 'a6b7c8d9-a4b5-4c6d-8f70-8b9c0d1e2f3a'
}

describe('receipt data', () => {
  // Connects on its first operation
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db(`${version.apiVersion}-data-test`)

  beforeAll(async () => {
    await db.dropDatabase()
    await syncDataSchemas(
      db,
      [version.receipts, version.history],
      version.logger
    )

    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
    vi.useRealTimers()
  })

  beforeEach(async () => {
    await db.collection(collectionName).deleteMany({})
    await db.collection(version.history.collectionName).deleteMany({})
  })

  // Entities are written in a transaction, as recordRequest's
  const createIn = (database, toStore) =>
    withTransaction(client, (session) =>
      createReceiptRecord(database, toStore, { session })
    )

  describe('createReceiptRecord', () => {
    it('stores its envelope against its deliveryId, not the request', async () => {
      const now = new Date()

      const result = await createIn(db, record)

      const recordInDb = await db
        .collection(collectionName)
        .findOne({ deliveryId: record.deliveryId })
      expect(recordInDb).toEqual(result)
      expect(recordInDb).toEqual({
        _id: expect.any(ObjectId),
        orgId: record.orgId,
        requestId: record.requestId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        deliveryId: record.deliveryId
      })
    })

    it('finds the receipt stored for a delivery', async () => {
      const stored = await createIn(db, record)

      expect(
        await version.receipts.findReceiptRecord(db, record.deliveryId)
      ).toEqual(stored)
    })

    it('rejects a second receipt for the same delivery, keeping the first', async () => {
      const first = await createIn(db, record)

      await expect(
        createIn(db, { ...record, requestId: 'another-request' })
      ).rejects.toMatchObject({ code: 11000 })

      expect(await db.collection(collectionName).find({}).toArray()).toEqual([
        first
      ])
    })

    it('writes in the session it is given', async () => {
      await expect(
        withTransaction(client, async (session) => {
          await createReceiptRecord(db, record, { session })
          throw new Error('Aborted')
        })
      ).rejects.toThrow('Aborted')

      expect(await db.collection(collectionName).countDocuments()).toBe(0)
    })

    it('is rejected by MongoDB when it does not match the DB schema', async () => {
      await expect(
        createIn(db, { ...record, orgId: undefined })
      ).rejects.toBeInstanceOf(DocumentValidationError)

      expect(await db.collection(collectionName).countDocuments()).toBe(0)
    })

    it('handles database errors', async () => {
      const mockError = new Error('Database error')
      const failingDb = {
        collection: vi.fn().mockImplementation(() => {
          throw mockError
        })
      }

      await expect(createIn(failingDb, record)).rejects.toThrow(
        mockError.message
      )
    })
  })
})
