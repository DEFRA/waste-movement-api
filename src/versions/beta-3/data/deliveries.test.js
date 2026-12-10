import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { withTransaction } from '#/common/data/with-transaction.js'
import {
  dataSchemas,
  collectionName as versionCollectionName,
  version
} from '../index.js'
import { hazardousWasteItem, wasteItem } from '../schemas/test-helpers.js'

const collectionName = versionCollectionName('deliveries')

const { deliveries: data } = version
const {
  findDeliveryMovementIds,
  findDeliverySummary,
  createDeliveryRecords,
  createUndocumentedDeliveryRecord
} = data

const orgId = '57aed195-325e-45d5-b1fb-5f201e0324cf'
const requestId = 'e4f5a6b7-8293-4a4b-8d5e-6f7a8b9c0d1e'
const envelope = { orgId, requestId }
// An undocumented receipt's delivery reads the POST /receipts request
const undocumented = {
  deliveryId: '25KMT4Z9',
  orgId,
  requestId,
  payload: { reasonForNoDeliveryId: 'No delivery was recorded' }
}

const failingDb = (error) => ({
  collection: vi.fn().mockImplementation(() => {
    throw error
  })
})

describe('delivery data', () => {
  // Connects on its first operation. The shared in-memory MongoDB is a
  // replica set, because deliveries are written in recordRequest's
  // transaction.
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db(`${version.apiVersion}-data-test`)
  const deliveriesCollection = db.collection(collectionName)

  // Entities are written in a transaction, as recordRequest's
  const createIn = (database, groupings) =>
    withTransaction(client, (session) =>
      createDeliveryRecords(database, envelope, groupings, { session })
    )

  const createUndocumentedIn = (database, delivery) =>
    withTransaction(client, (session) =>
      createUndocumentedDeliveryRecord(database, delivery, { session })
    )

  const store = (deliveryId, movementIds, wasteType = 'NON_HAZARDOUS') =>
    createIn(db, [{ deliveryId, movementIds, wasteType }])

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

  describe('findDeliveryMovementIds', () => {
    it('returns the movement ids delivered under the delivery id', async () => {
      await store('25KMT4Z9', ['25HRA0B2', '25HRA0B3'])

      const result = await findDeliveryMovementIds(db, '25KMT4Z9')

      expect(result).toEqual(['25HRA0B2', '25HRA0B3'])
    })

    it('combines and deduplicates every record with the delivery id', async () => {
      // A resubmitted hazardous movement stores a second record
      await store('25HRZ9X7', ['25HRZ9X7'], 'HAZARDOUS')
      await store('25HRZ9X7', ['25HRZ9X7'], 'HAZARDOUS')

      const result = await findDeliveryMovementIds(db, '25HRZ9X7')

      expect(result).toEqual(['25HRZ9X7'])
    })

    it("returns an empty list for an undocumented receipt's delivery", async () => {
      await createUndocumentedIn(db, undocumented)

      const result = await findDeliveryMovementIds(db, '25KMT4Z9')

      expect(result).toEqual([])
    })

    it('returns null when no delivery with the given id exists', async () => {
      const result = await findDeliveryMovementIds(db, '25KMT4Z9')

      expect(result).toBeNull()
    })
  })

  describe('findDeliverySummary', () => {
    it('returns who recorded the delivery and the movement ids it delivered', async () => {
      await store('25KMT4Z9', ['25HRA0B2', '25HRA0B3'])

      expect(await findDeliverySummary(db, '25KMT4Z9')).toEqual({
        orgIds: [orgId],
        movementIds: ['25HRA0B2', '25HRA0B3']
      })
    })

    it('combines and deduplicates every record with the delivery id', async () => {
      // A resubmitted hazardous movement stores a second record
      await store('25HRZ9X7', ['25HRZ9X7'], 'HAZARDOUS')
      await store('25HRZ9X7', ['25HRZ9X7'], 'HAZARDOUS')

      expect(await findDeliverySummary(db, '25HRZ9X7')).toEqual({
        orgIds: [orgId],
        movementIds: ['25HRZ9X7']
      })
    })

    it("has no movement ids for an undocumented receipt's delivery", async () => {
      await createUndocumentedIn(db, undocumented)

      expect(await findDeliverySummary(db, '25KMT4Z9')).toEqual({
        orgIds: [orgId],
        movementIds: []
      })
    })

    it('returns null when no delivery with the given id exists', async () => {
      expect(await findDeliverySummary(db, '25KMT4Z9')).toBeNull()
    })
  })

  describe('createUndocumentedDeliveryRecord', () => {
    it("stores an empty delivery referring to the undocumented receipt's request", async () => {
      const now = new Date()

      const result = await createUndocumentedIn(db, undocumented)

      expect(result).toEqual({ deliveryId: '25KMT4Z9' })
      expect(
        await deliveriesCollection.findOne({ deliveryId: '25KMT4Z9' })
      ).toEqual({
        _id: expect.any(ObjectId),
        orgId,
        requestId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        deliveryId: '25KMT4Z9',
        movementIds: [],
        wasteType: 'NON_HAZARDOUS'
      })
    })

    it("is hazardous when any of the receipt's waste items declares hazardous properties", async () => {
      await createUndocumentedIn(db, {
        ...undocumented,
        payload: { wasteItems: [wasteItem, hazardousWasteItem] }
      })

      expect(
        await deliveriesCollection.findOne({ deliveryId: '25KMT4Z9' })
      ).toMatchObject({ wasteType: 'HAZARDOUS' })
    })

    it('handles database errors', async () => {
      const mockError = new Error('Database error')

      await expect(
        createUndocumentedIn(failingDb(mockError), undocumented)
      ).rejects.toThrow(mockError.message)
    })
  })

  describe('createDeliveryRecords', () => {
    const groupings = [
      {
        deliveryId: '25KMT4Z9',
        movementIds: ['25HRA0B1', '25HRA0B2'],
        wasteType: 'NON_HAZARDOUS'
      },
      {
        deliveryId: '25HRA0B4',
        movementIds: ['25HRA0B4'],
        wasteType: 'HAZARDOUS'
      },
      {
        deliveryId: '25HRA0B3',
        movementIds: ['25HRA0B3'],
        wasteType: 'HAZARDOUS'
      }
    ]

    const storeInTransaction = (toStore) => createIn(db, toStore)

    it('stores every delivery in input order, sharing the requestId', async () => {
      const now = new Date()

      const result = await createIn(db, groupings)

      const recordsInDb = await deliveriesCollection
        .find({ requestId })
        .toArray()

      expect(recordsInDb).toEqual(result)
      expect(recordsInDb).toEqual(
        groupings.map((grouping) => ({
          _id: expect.any(ObjectId),
          orgId,
          requestId,
          revision: 0,
          createdAt: now,
          updatedAt: now,
          ...grouping
        }))
      )
    })

    it('is rejected by MongoDB when it does not match the DB schema', async () => {
      const [nonHazardous] = groupings

      await expect(
        createIn(db, [{ ...nonHazardous, wasteType: 'UNKNOWN' }])
      ).rejects.toBeInstanceOf(DocumentValidationError)

      expect(await deliveriesCollection.countDocuments()).toBe(0)
    })

    describe('when a write fails part-way through the batch, in a transaction', () => {
      // Rejects the second delivery, after the first has been written, then
      // puts the collection's own validator back.
      const schemaValidator = { $jsonSchema: dataSchemas.delivery.schema }
      const [, second] = groupings
      const setValidator = (validator) =>
        db.command({ collMod: collectionName, validator })

      beforeEach(() =>
        setValidator({
          $and: [schemaValidator, { deliveryId: { $ne: second.deliveryId } }]
        })
      )
      afterEach(() => setValidator(schemaValidator))

      it('writes none of the deliveries', async () => {
        await expect(storeInTransaction(groupings)).rejects.toThrow()

        expect(await deliveriesCollection.countDocuments()).toBe(0)
      })

      it('leaves exactly one copy of each delivery once a retry succeeds', async () => {
        await expect(storeInTransaction(groupings)).rejects.toThrow()
        await setValidator(schemaValidator)

        await storeInTransaction(groupings)

        const recordsInDb = await deliveriesCollection
          .find({}, { projection: { _id: 0, deliveryId: 1 } })
          .toArray()
        expect(recordsInDb).toEqual(
          groupings.map(({ deliveryId }) => ({ deliveryId }))
        )
      })
    })

    it('handles database errors', async () => {
      const mockError = new Error('Database error')

      await expect(createIn(failingDb(mockError), groupings)).rejects.toThrow(
        mockError.message
      )
    })
  })
})
