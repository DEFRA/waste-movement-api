import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/entity-store.js'
import { ConcurrentChangeError } from './movements.js'
import { fromPayload, hashPayload } from '#/common/data/payload.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { forwardedClient } from '#test/data/organisation-headers.js'
import { collectionName as versionCollectionName, version } from '../index.js'
import { hazardousWasteItem, wasteItem } from '../schemas/test-helpers.js'

const collectionName = versionCollectionName('movements')
const historyCollectionName = versionCollectionName('movement-history')

const { movements } = version
const {
  getMovementRecord,
  findMovements,
  findMovementHistory,
  createMovementRecord,
  updateMovementRecord,
  cancelMovementRecord
} = movements

const orgId = '57aed195-325e-45d5-b1fb-5f201e0324cf'
const requestId = 'a8f2c3e1-4b5d-4c6e-9f70-1a2b3c4d5e6f'
const reasonForChange = 'Weighed at the weighbridge'

// An update, from another software provider than created the Movement
const update = (payload, overrides = {}) => ({
  orgId,
  clientId: 'updating-client',
  clientName: null,
  requestId: 'c3d4e5f6-0718-4293-a4b5-c6d7e8f9a0b1',
  payload,
  reasonForChange,
  ...overrides
})

const movement = (movementId, wasteItems = [wasteItem]) => ({
  movementId,
  orgId,
  ...forwardedClient,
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
  const historyCollection = db.collection(historyCollectionName)

  beforeAll(async () => {
    await db.dropDatabase()
    await syncDataSchemas(db, [movements, movements.history], version.logger)

    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
    vi.useRealTimers()
  })

  beforeEach(async () => {
    await movementsCollection.deleteMany({})
    await historyCollection.deleteMany({})
  })

  // Stores a Movement and returns its document as stored
  const storedMovement = async (movementId) => {
    await createMovementRecord(db, movement(movementId))
    return getMovementRecord(db, movementId)
  }

  describe('getMovementRecord', () => {
    it('gets the movement with the given movementId', async () => {
      await createMovementRecord(db, movement('25HRA0B2'))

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
      await createMovementRecord(db, movement('25HRA0B1', [hazardousWasteItem]))
      await createMovementRecord(db, movement('25HRA0B2'))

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
    it('stores the envelope, the request as sent and whether it is hazardous', async () => {
      const now = new Date()
      const input = movement('25HRA0B2')

      const result = await createMovementRecord(db, input)
      const recordInDb = await movementsCollection.findOne({
        movementId: '25HRA0B2'
      })

      expect(result).toEqual({ movementId: '25HRA0B2' })
      expect(recordInDb).toEqual({
        _id: expect.any(ObjectId),
        orgId,
        ...forwardedClient,
        requestId,
        revision: 0,
        createdAt: now,
        updatedAt: now,
        payload: expect.anything(),
        payloadHash: hashPayload(input.payload),
        movementId: '25HRA0B2',
        isHazardous: false,
        isCancelled: false,
        reasonForChange: null
      })
      expect(fromPayload(recordInDb.payload)).toEqual(input.payload)
    })

    it('rejects a movementId that is already stored', async () => {
      await createMovementRecord(db, movement('25HRA0B2'))

      await expect(
        createMovementRecord(db, movement('25HRA0B2'))
      ).rejects.toMatchObject({ code: 11000 })
    })

    it('is rejected before the write when it does not match the DB schema', async () => {
      await expect(
        createMovementRecord(db, { ...movement('25HRA0B2'), requestId: 1 })
      ).rejects.toBeInstanceOf(DocumentValidationError)

      expect(await movementsCollection.countDocuments()).toBe(0)
    })

    it('handles database errors', async () => {
      const mockError = new Error('Database error')

      await expect(
        createMovementRecord(failingDb(mockError), movement('25HRA0B2'))
      ).rejects.toThrow(mockError.message)
    })
  })

  describe('updateMovementRecord', () => {
    test("replaces the Movement with its next revision, holding the update's request and envelope", async () => {
      const current = await storedMovement('25HRA0B2')
      vi.advanceTimersByTime(1000)
      const payload = { wasteItems: [hazardousWasteItem] }

      const updated = await updateMovementRecord(
        db,
        client,
        current,
        update(payload)
      )
      const recordInDb = await getMovementRecord(db, '25HRA0B2')

      expect(recordInDb).toEqual(updated)
      expect(recordInDb).toEqual({
        ...current,
        clientId: 'updating-client',
        clientName: null,
        requestId: 'c3d4e5f6-0718-4293-a4b5-c6d7e8f9a0b1',
        revision: 1,
        updatedAt: new Date(),
        payload: expect.anything(),
        payloadHash: hashPayload(payload),
        isHazardous: true,
        reasonForChange
      })
      expect(fromPayload(recordInDb.payload)).toEqual(payload)
    })

    test('keeps the revision it replaced in the history, as it was', async () => {
      const current = await storedMovement('25HRA0B2')

      await updateMovementRecord(
        db,
        client,
        current,
        update({ wasteItems: [hazardousWasteItem] })
      )

      expect(await findMovementHistory(db, '25HRA0B2')).toEqual([
        { ...current, _id: expect.any(ObjectId) }
      ])
    })

    test('keeps every revision replaced, oldest first, each with who wrote it', async () => {
      const first = await storedMovement('25HRA0B2')
      const second = await updateMovementRecord(
        db,
        client,
        first,
        update({ wasteItems: [hazardousWasteItem] })
      )
      await updateMovementRecord(
        db,
        client,
        second,
        update(
          { wasteItems: [wasteItem] },
          { requestId: 'third-request', reasonForChange: null }
        )
      )

      expect(await getMovementRecord(db, '25HRA0B2')).toMatchObject({
        revision: 2,
        requestId: 'third-request',
        isHazardous: false,
        reasonForChange: null
      })
      expect(await findMovementHistory(db, '25HRA0B2')).toEqual([
        { ...first, _id: expect.any(ObjectId) },
        { ...second, _id: expect.any(ObjectId) }
      ])
    })

    test('stores nothing when another request changed it first', async () => {
      const current = await storedMovement('25HRA0B2')
      await updateMovementRecord(
        db,
        client,
        current,
        update({ wasteItems: [hazardousWasteItem] })
      )
      const afterFirst = await getMovementRecord(db, '25HRA0B2')

      await expect(
        updateMovementRecord(db, client, current, update({ wasteItems: [] }))
      ).rejects.toBeInstanceOf(ConcurrentChangeError)

      expect(await getMovementRecord(db, '25HRA0B2')).toEqual(afterFirst)
      expect(await findMovementHistory(db, '25HRA0B2')).toHaveLength(1)
    })

    test('rolls back its history entry when the revision no longer matches', async () => {
      const current = await storedMovement('25HRA0B2')
      await movementsCollection.updateOne(
        { movementId: '25HRA0B2' },
        { $set: { revision: 5 } }
      )

      await expect(
        updateMovementRecord(db, client, current, update({ wasteItems: [] }))
      ).rejects.toMatchObject({
        name: 'ConcurrentChangeError',
        statusCode: 409
      })

      expect(await findMovementHistory(db, '25HRA0B2')).toEqual([])
    })

    test('is rejected before the write when it does not match the DB schema', async () => {
      const current = await storedMovement('25HRA0B2')

      await expect(
        updateMovementRecord(
          db,
          client,
          current,
          update({ wasteItems: [] }, { reasonForChange: 1 })
        )
      ).rejects.toBeInstanceOf(DocumentValidationError)

      expect(await getMovementRecord(db, '25HRA0B2')).toEqual(current)
      expect(await findMovementHistory(db, '25HRA0B2')).toEqual([])
    })

    test('handles database errors', async () => {
      const current = await storedMovement('25HRA0B2')
      const failingClient = {
        startSession: () => {
          throw new Error('Database error')
        }
      }

      await expect(
        updateMovementRecord(db, failingClient, current, update({}))
      ).rejects.toThrow('Database error')
    })
  })

  describe('cancelMovementRecord', () => {
    const cancellation = {
      orgId,
      clientId: 'cancelling-client',
      clientName: null,
      requestId: 'd4e5f6a7-1829-43a4-b5c6-d7e8f9a0b1c2',
      reasonForChange: 'Created twice by mistake'
    }

    test("replaces the Movement with its next revision, the same request cancelled by the cancellation's request", async () => {
      const current = await storedMovement('25HRA0B2')
      vi.advanceTimersByTime(1000)

      const cancelled = await cancelMovementRecord(
        db,
        client,
        current,
        cancellation
      )

      expect(await getMovementRecord(db, '25HRA0B2')).toEqual(cancelled)
      expect(cancelled).toEqual({
        ...current,
        ...cancellation,
        revision: 1,
        updatedAt: new Date(),
        isCancelled: true
      })
    })

    test('keeps the revision it replaced in the history, as it was', async () => {
      const current = await storedMovement('25HRA0B2')

      await cancelMovementRecord(db, client, current, cancellation)

      expect(await findMovementHistory(db, '25HRA0B2')).toEqual([
        { ...current, _id: expect.any(ObjectId) }
      ])
    })

    test('stores nothing when another request changed it first', async () => {
      const current = await storedMovement('25HRA0B2')
      await cancelMovementRecord(db, client, current, cancellation)
      const afterFirst = await getMovementRecord(db, '25HRA0B2')

      await expect(
        cancelMovementRecord(db, client, current, cancellation)
      ).rejects.toBeInstanceOf(ConcurrentChangeError)

      expect(await getMovementRecord(db, '25HRA0B2')).toEqual(afterFirst)
      expect(await findMovementHistory(db, '25HRA0B2')).toHaveLength(1)
    })

    test('handles database errors', async () => {
      const current = await storedMovement('25HRA0B2')
      const failingClient = {
        startSession: () => {
          throw new Error('Database error')
        }
      }

      await expect(
        cancelMovementRecord(db, failingClient, current, cancellation)
      ).rejects.toThrow('Database error')
    })
  })
})
