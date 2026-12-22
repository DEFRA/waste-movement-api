import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { withTransaction } from '#/common/data/with-transaction.js'
import { collectionName as versionCollectionName, version } from '../index.js'

const collectionName = versionCollectionName('deliveries')

const { deliveries: data } = version
const {
  findDeliveryRecord,
  findOwnDeliveryRecord,
  findMovementDeliveries,
  createDeliveryRecord,
  cancelDeliveryRecord
} = data

const orgId = '57aed195-325e-45d5-b1fb-5f201e0324cf'
const otherOrgId = '0d3e1f2a-3b4c-4d5e-8f6a-7b8c9d0e1f2a'
const requestId = 'e4f5a6b7-8293-4a4b-8d5e-6f7a8b9c0d1e'
const failingDb = (error) => ({
  collection: vi.fn().mockImplementation(() => {
    throw error
  })
})

const nonHazardous = {
  deliveryId: '25KMT4Z9',
  movementIds: ['25HRA0B2', '25HRA0B3'],
  wasteType: 'NON_HAZARDOUS'
}

describe('delivery data', () => {
  // Connects on its first operation. The shared in-memory MongoDB is a
  // replica set, because deliveries are written in recordRequest's
  // transaction.
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db(`${version.apiVersion}-data-test`)
  const deliveriesCollection = db.collection(collectionName)

  // Entities are written in a transaction, as recordRequest's
  const createIn = (database, delivery, envelope = { orgId, requestId }) =>
    withTransaction(client, (session) =>
      createDeliveryRecord(database, envelope, delivery, { session })
    )

  const store = (delivery = nonHazardous, envelope) =>
    createIn(db, delivery, {
      orgId,
      requestId: `${requestId}-${delivery.deliveryId}`,
      ...envelope
    })

  const cancel = (current) =>
    withTransaction(client, (session) =>
      cancelDeliveryRecord(
        db,
        current,
        { requestId: `cancel-${current.deliveryId}`, reason: 'Wrong site' },
        { session }
      )
    )

  beforeAll(async () => {
    await db.dropDatabase()
    await syncDataSchemas(db, [data, version.history], version.logger)

    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
    vi.useRealTimers()
  })

  beforeEach(async () => {
    await deliveriesCollection.deleteMany({})
    await db.collection(version.history.collectionName).deleteMany({})
  })

  describe('findDeliveryRecord', () => {
    it('returns the delivery with the given id', async () => {
      const stored = await store()

      expect(await findDeliveryRecord(db, '25KMT4Z9')).toEqual(stored)
    })

    it('returns another organisation’s delivery', async () => {
      const stored = await store(nonHazardous, { orgId: otherOrgId })

      expect(await findDeliveryRecord(db, '25KMT4Z9')).toEqual(stored)
    })

    it('returns a cancelled delivery', async () => {
      const cancelled = await cancel(await store())

      expect(await findDeliveryRecord(db, '25KMT4Z9')).toEqual(cancelled)
    })

    it('returns null when no delivery with the given id exists', async () => {
      expect(await findDeliveryRecord(db, '25KMT4Z9')).toBeNull()
    })
  })

  describe('findOwnDeliveryRecord', () => {
    it("returns the organisation's delivery with the given id", async () => {
      const stored = await store()

      expect(await findOwnDeliveryRecord(db, '25KMT4Z9', orgId)).toEqual(stored)
    })

    it("returns null for another organisation's delivery", async () => {
      await store()

      expect(await findOwnDeliveryRecord(db, '25KMT4Z9', otherOrgId)).toBeNull()
    })

    it('returns null when no delivery with the given id exists', async () => {
      expect(await findOwnDeliveryRecord(db, '25KMT4Z9', orgId)).toBeNull()
    })
  })

  describe('findMovementDeliveries', () => {
    it('returns every delivery of the movement, oldest first', async () => {
      const first = await store()
      vi.advanceTimersByTime(1000)
      const second = await store({
        ...nonHazardous,
        deliveryId: '25KMT5A1',
        movementIds: ['25HRA0B2']
      })

      expect(await findMovementDeliveries(db, '25HRA0B2')).toEqual([
        first,
        second
      ])
    })

    it('leaves out a cancelled delivery', async () => {
      await cancel(await store())

      expect(await findMovementDeliveries(db, '25HRA0B2')).toEqual([])
    })
  })

  describe('createDeliveryRecord', () => {
    it('stores the delivery, not cancelled, under the request', async () => {
      const now = new Date()

      const result = await createIn(db, nonHazardous)

      expect(await deliveriesCollection.find({}).toArray()).toEqual([result])
      expect(result).toEqual({
        _id: expect.any(ObjectId),
        orgId,
        requestId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        ...nonHazardous,
        isCancelled: false
      })
    })

    it('rejects a Delivery ID already stored, storing nothing more', async () => {
      // A hazardous Movement delivered again reuses its Movement ID
      const hazardous = {
        deliveryId: '25HRZ9X7',
        movementIds: ['25HRZ9X7'],
        wasteType: 'HAZARDOUS'
      }
      await store(hazardous)

      await expect(
        createIn(db, hazardous, { orgId: otherOrgId, requestId: 'second' })
      ).rejects.toMatchObject({ code: 11000 })

      expect(await deliveriesCollection.countDocuments({})).toBe(1)
    })

    it('is rejected by MongoDB when it does not match the DB schema', async () => {
      await expect(
        createIn(db, { ...nonHazardous, wasteType: 'UNKNOWN' })
      ).rejects.toBeInstanceOf(DocumentValidationError)

      expect(await deliveriesCollection.countDocuments()).toBe(0)
    })

    it('handles database errors', async () => {
      const mockError = new Error('Database error')

      await expect(
        createIn(failingDb(mockError), nonHazardous)
      ).rejects.toThrow(mockError.message)
    })
  })

  describe('cancelDeliveryRecord', () => {
    it('keeps the delivery, marked cancelled, as its next revision', async () => {
      const stored = await store()
      vi.advanceTimersByTime(1000)

      const cancelled = await cancel(stored)

      expect(cancelled).toEqual({
        ...stored,
        revision: 1,
        updatedAt: new Date(),
        isCancelled: true
      })
      expect(await findDeliveryRecord(db, '25KMT4Z9')).toEqual(cancelled)
    })

    it('writes a cancelled history entry with the reason', async () => {
      const stored = await store()

      await cancel(stored)

      const history = await version.history.findEntityHistory(
        db,
        'delivery',
        stored._id
      )
      expect(history.at(-1)).toMatchObject({
        revision: 1,
        action: 'cancelled',
        requestId: 'cancel-25KMT4Z9',
        reason: 'Wrong site'
      })
    })

    it('handles database errors', async () => {
      const stored = await store()
      const mockError = new Error('Database error')

      await expect(
        withTransaction(client, (session) =>
          cancelDeliveryRecord(
            failingDb(mockError),
            stored,
            { requestId, reason: 'Wrong site' },
            { session }
          )
        )
      ).rejects.toThrow(mockError.message)
    })
  })
})
