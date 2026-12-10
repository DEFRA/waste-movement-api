import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { ConcurrentChangeError } from '#/common/data/entity-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { withTransaction } from '#/common/data/with-transaction.js'
import { collectionName as versionCollectionName, version } from '../index.js'

const collectionName = versionCollectionName('receipts')

const {
  createReceiptRecord,
  findReceiptRecord,
  updateReceiptRecord,
  cancelReceiptRecord
} = version.receipts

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
  const inTransaction = (write) =>
    withTransaction(client, (session) => write({ session }))

  const entriesOf = (document) =>
    version.history.findEntityHistory(db, 'receipt', document._id)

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

  describe('updateReceiptRecord', () => {
    const update = {
      requestId: 'e5f6a7b8-2930-44b5-c6d7-e8f9a0b1c2d3',
      reason: 'Receipt time corrected'
    }
    const updateIn = (current) =>
      inTransaction((options) =>
        updateReceiptRecord(db, current, update, options)
      )

    it('stores its next revision', async () => {
      const current = await createIn(db, record)
      vi.advanceTimersByTime(1000)

      const updated = await updateIn(current)

      expect(updated).toEqual({
        ...current,
        revision: 1,
        updatedAt: new Date()
      })
      expect(await findReceiptRecord(db, record.deliveryId)).toEqual(updated)
    })

    it("records it as updated by the update's request, for its reason", async () => {
      const current = await createIn(db, record)

      await updateIn(current)

      expect(await entriesOf(current)).toEqual([
        expect.objectContaining({ revision: 0, action: 'created' }),
        expect.objectContaining({ revision: 1, action: 'updated', ...update })
      ])
    })

    it('stores nothing when another request changed it first', async () => {
      const current = await createIn(db, record)
      const afterFirst = await updateIn(current)

      await expect(updateIn(current)).rejects.toBeInstanceOf(
        ConcurrentChangeError
      )

      expect(await findReceiptRecord(db, record.deliveryId)).toEqual(afterFirst)
      expect(await entriesOf(current)).toHaveLength(2)
    })
  })

  describe('cancelReceiptRecord', () => {
    const cancellation = {
      requestId: 'f6a7b8c9-3a41-45c6-d7e8-f9a0b1c2d3e4',
      reason: 'Receipt recorded by mistake.'
    }
    const cancelIn = (current) =>
      inTransaction((options) =>
        cancelReceiptRecord(db, current, cancellation, options)
      )

    it('removes it, returning the revision it would have been', async () => {
      const current = await createIn(db, record)
      vi.advanceTimersByTime(1000)

      const cancelled = await cancelIn(current)

      expect(cancelled).toEqual({
        ...current,
        revision: 1,
        updatedAt: new Date()
      })
      expect(await findReceiptRecord(db, record.deliveryId)).toBeNull()
    })

    it("records it as cancelled by the cancellation's request, for its reason, keeping its history", async () => {
      const current = await createIn(db, record)

      await cancelIn(current)

      expect(await entriesOf(current)).toEqual([
        expect.objectContaining({ revision: 0, action: 'created' }),
        expect.objectContaining({
          revision: 1,
          action: 'cancelled',
          ...cancellation
        })
      ])
    })

    it('frees its deliveryId, so a new Receipt can be recorded', async () => {
      await cancelIn(await createIn(db, record))

      const recordedAgain = await createIn(db, {
        ...record,
        requestId: 'another-request'
      })

      expect(await findReceiptRecord(db, record.deliveryId)).toEqual(
        recordedAgain
      )
    })

    it('stores nothing when another request changed it first', async () => {
      const current = await createIn(db, record)
      const updated = await inTransaction((options) =>
        updateReceiptRecord(
          db,
          current,
          { requestId: 'updating-request', reason: 'Corrected' },
          options
        )
      )

      await expect(cancelIn(current)).rejects.toBeInstanceOf(
        ConcurrentChangeError
      )

      expect(await findReceiptRecord(db, record.deliveryId)).toEqual(updated)
      expect(await entriesOf(current)).toHaveLength(2)
    })
  })
})
