import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { withTransaction } from '#/common/data/with-transaction.js'
import { collectionName as versionCollectionName, version } from '../index.js'
import { hazardousWasteItem, wasteItem } from '../schemas/test-helpers.js'

const collectionName = versionCollectionName('movements')

const { movements } = version
const { getMovementRecord, findMovements, createMovementRecord } = movements

const orgId = '57aed195-325e-45d5-b1fb-5f201e0324cf'
const requestId = 'a8f2c3e1-4b5d-4c6e-9f70-1a2b3c4d5e6f'

const movement = (movementId, wasteItems = [wasteItem]) => ({
  movementId,
  orgId,
  requestId,
  payload: { wasteItems }
})

const failingDb = (error) => ({
  collection: vi.fn().mockImplementation(() => {
    throw error
  })
})

describe('movement data', () => {
  // Connects on its first operation
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db(`${version.apiVersion}-data-test`)
  const movementsCollection = db.collection(collectionName)

  beforeAll(async () => {
    await db.dropDatabase()
    await syncDataSchemas(db, [movements, version.history], version.logger)

    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
    vi.useRealTimers()
  })

  beforeEach(async () => {
    await movementsCollection.deleteMany({})
    await db.collection(version.history.collectionName).deleteMany({})
  })

  // Entities are written in a transaction, as recordRequest's
  const createIn = (database, toStore) =>
    withTransaction(client, (session) =>
      createMovementRecord(database, toStore, { session })
    )

  describe('getMovementRecord', () => {
    it('gets the movement with the given movementId', async () => {
      await createIn(db, movement('25HRA0B2'))

      expect(await getMovementRecord(db, '25HRA0B2')).toMatchObject({
        movementId: '25HRA0B2'
      })
    })

    it('returns null when a movementId is not found', async () => {
      expect(await getMovementRecord(db, 'nonExistentId')).toBeNull()
    })

    it('handles database errors', async () => {
      const mockError = new Error('Database error')

      await expect(
        getMovementRecord(failingDb(mockError), '25HRA0B2')
      ).rejects.toThrow(mockError.message)
    })
  })

  describe('findMovements', () => {
    it('returns the movements that exist, with only whether each is hazardous', async () => {
      await createIn(db, movement('25HRA0B1', [hazardousWasteItem]))
      await createIn(db, movement('25HRA0B2'))

      const result = await findMovements(db, [
        '25HRA0B1',
        '25HRA0B2',
        '25HRA0B3'
      ])

      expect(result).toEqual(
        expect.arrayContaining([
          { movementId: '25HRA0B1', isHazardous: true },
          { movementId: '25HRA0B2', isHazardous: false }
        ])
      )
      expect(result).toHaveLength(2)
    })

    it('returns an empty array when none exist', async () => {
      expect(await findMovements(db, ['25HRA0B1'])).toEqual([])
    })
  })

  describe('createMovementRecord', () => {
    it('stores the envelope and whether it is hazardous, not the request', async () => {
      const now = new Date()
      const result = await createIn(db, movement('25HRA0B2'))
      const recordInDb = await movementsCollection.findOne({
        movementId: '25HRA0B2'
      })

      expect(result).toEqual({ movementId: '25HRA0B2' })
      expect(recordInDb).toEqual({
        _id: expect.any(ObjectId),
        orgId,
        requestId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        movementId: '25HRA0B2',
        isHazardous: false
      })
    })

    it('rejects a movementId that is already stored', async () => {
      await createIn(db, movement('25HRA0B2'))

      await expect(createIn(db, movement('25HRA0B2'))).rejects.toMatchObject({
        code: 11000
      })
    })

    it('is rejected by MongoDB when it does not match the DB schema', async () => {
      await expect(
        createIn(db, { ...movement('25HRA0B2'), requestId: 1 })
      ).rejects.toBeInstanceOf(DocumentValidationError)

      expect(await movementsCollection.countDocuments()).toBe(0)
    })

    it('handles database errors', async () => {
      const mockError = new Error('Database error')

      await expect(
        createIn(failingDb(mockError), movement('25HRA0B2'))
      ).rejects.toThrow(mockError.message)
    })
  })
})
