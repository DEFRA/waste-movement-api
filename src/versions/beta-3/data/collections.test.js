import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { withTransaction } from '#/common/data/with-transaction.js'
import { collectionName as versionCollectionName, version } from '../index.js'

const collectionName = versionCollectionName('collections')

const { createCollectionRecord } = version.collections

const record = {
  movementId: '25HRA0B2',
  orgId: '57aed195-325e-45d5-b1fb-5f201e0324cf',
  requestId: 'c2d3e4f5-6071-4829-8b3c-4d5e6f7a8b9c'
}

describe('collection data', () => {
  // Connects on its first operation
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db(`${version.apiVersion}-data-test`)

  beforeAll(async () => {
    await db.dropDatabase()
    await syncDataSchemas(
      db,
      [version.collections, version.history],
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
      createCollectionRecord(database, toStore, { session })
    )

  describe('createCollectionRecord', () => {
    it('stores its envelope against its movementId, not the request', async () => {
      const now = new Date()

      const result = await createIn(db, record)

      const recordInDb = await db
        .collection(collectionName)
        .findOne({ movementId: record.movementId })
      expect(recordInDb).toEqual(result)
      expect(recordInDb).toEqual({
        _id: expect.any(ObjectId),
        orgId: record.orgId,
        requestId: record.requestId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        movementId: record.movementId
      })
    })

    it('finds the Collection stored for a movement', async () => {
      const stored = await createIn(db, record)

      expect(
        await version.collections.findCollectionRecord(db, record.movementId)
      ).toEqual(stored)
    })

    it('rejects a second Collection for the same movement, keeping the first', async () => {
      const first = await createIn(db, record)

      await expect(
        createIn(db, { ...record, requestId: 'another-request' })
      ).rejects.toMatchObject({ code: 11000 })

      expect(await db.collection(collectionName).find({}).toArray()).toEqual([
        first
      ])
    })

    it('is rejected by MongoDB when it does not match the DB schema', async () => {
      await expect(
        createIn(db, { ...record, movementId: undefined })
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
