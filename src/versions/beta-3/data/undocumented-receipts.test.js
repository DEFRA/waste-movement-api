import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { ConcurrentChangeError } from '#/common/data/entity-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { withTransaction } from '#/common/data/with-transaction.js'
import { collectionName as versionCollectionName, version } from '../index.js'

const collectionName = versionCollectionName('undocumented-receipts')

const {
  createUndocumentedReceiptRecord,
  findUndocumentedReceiptRecord,
  updateUndocumentedReceiptRecord,
  cancelUndocumentedReceiptRecord
} = version.undocumentedReceipts

const record = {
  undocumentedReceiptId: '25RCP7Q4',
  orgId: '57aed195-325e-45d5-b1fb-5f201e0324cf',
  requestId: 'f5a6b7c8-93a4-4b5c-9e6f-7a8b9c0d1e2f'
}

describe('undocumented receipt data', () => {
  // Connects on its first operation
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db(`${version.apiVersion}-undocumented-receipt-data-test`)

  beforeAll(async () => {
    await db.dropDatabase()
    await syncDataSchemas(
      db,
      [version.undocumentedReceipts, version.history],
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
      createUndocumentedReceiptRecord(database, toStore, { session })
    )
  const inTransaction = (write) =>
    withTransaction(client, (session) => write({ session }))

  const entriesOf = (document) =>
    version.history.findEntityHistory(db, 'undocumented-receipt', document._id)

  describe('createUndocumentedReceiptRecord', () => {
    it('stores its envelope against its own ID, with no Delivery', async () => {
      const now = new Date()

      const result = await createIn(db, record)

      const recordInDb = await db
        .collection(collectionName)
        .findOne({ undocumentedReceiptId: record.undocumentedReceiptId })
      expect(recordInDb).toEqual(result)
      expect(recordInDb).toEqual({
        _id: expect.any(ObjectId),
        orgId: record.orgId,
        requestId: record.requestId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        undocumentedReceiptId: record.undocumentedReceiptId
      })
    })

    it('records it as created, as an undocumented receipt, by its request', async () => {
      const stored = await createIn(db, record)

      expect(await entriesOf(stored)).toEqual([
        expect.objectContaining({
          entityType: 'undocumented-receipt',
          revision: 0,
          action: 'created',
          requestId: record.requestId
        })
      ])
    })

    it('finds the undocumented receipt by its ID', async () => {
      const stored = await createIn(db, record)

      expect(
        await findUndocumentedReceiptRecord(db, record.undocumentedReceiptId)
      ).toEqual(stored)
    })

    it('finds nothing for an ID never stored', async () => {
      expect(await findUndocumentedReceiptRecord(db, '25RCP9Z9')).toBeNull()
    })

    it('rejects a second one with the same ID, keeping the first', async () => {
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
          await createUndocumentedReceiptRecord(db, record, { session })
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

  describe('updateUndocumentedReceiptRecord', () => {
    const update = {
      requestId: 'e5f6a7b8-2930-44b5-c6d7-e8f9a0b1c2d3',
      reason: 'Classification corrected'
    }
    const updateIn = (current) =>
      inTransaction((options) =>
        updateUndocumentedReceiptRecord(db, current, update, options)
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
      expect(
        await findUndocumentedReceiptRecord(db, record.undocumentedReceiptId)
      ).toEqual(updated)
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

      expect(
        await findUndocumentedReceiptRecord(db, record.undocumentedReceiptId)
      ).toEqual(afterFirst)
      expect(await entriesOf(current)).toHaveLength(2)
    })
  })

  describe('cancelUndocumentedReceiptRecord', () => {
    const cancellation = {
      requestId: 'f6a7b8c9-3a41-45c6-d7e8-f9a0b1c2d3e4',
      reason: 'Receipt recorded by mistake.'
    }
    const cancelIn = (current) =>
      inTransaction((options) =>
        cancelUndocumentedReceiptRecord(db, current, cancellation, options)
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
      expect(
        await findUndocumentedReceiptRecord(db, record.undocumentedReceiptId)
      ).toBeNull()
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

    it('stores nothing when another request changed it first', async () => {
      const current = await createIn(db, record)
      const updated = await inTransaction((options) =>
        updateUndocumentedReceiptRecord(
          db,
          current,
          { requestId: 'updating-request', reason: 'Corrected' },
          options
        )
      )

      await expect(cancelIn(current)).rejects.toBeInstanceOf(
        ConcurrentChangeError
      )

      expect(
        await findUndocumentedReceiptRecord(db, record.undocumentedReceiptId)
      ).toEqual(updated)
      expect(await entriesOf(current)).toHaveLength(2)
    })
  })
})
