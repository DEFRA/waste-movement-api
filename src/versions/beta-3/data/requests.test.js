import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { fromPayload, hashPayload } from '#/common/data/payload.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { forwardedClient } from '#test/data/organisation-headers.js'
import { collectionName as versionCollectionName, version } from '../index.js'

const collectionName = versionCollectionName('requests')

const { createRequestRecord, findRequestRecord } = version.requests

const request = {
  requestId: 'a8f2c3e1-4b5d-4c6e-9f70-1a2b3c4d5e6f',
  orgId: '57aed195-325e-45d5-b1fb-5f201e0324cf',
  ...forwardedClient,
  method: 'POST',
  path: '/beta-3/movements/{movementId}/collection',
  params: { movementId: '26ABC123' },
  payload: { b: [2, 1], a: { $odd: 'key.name' } }
}

describe('request data', () => {
  // Connects on its first operation
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db(`${version.apiVersion}-request-data-test`)

  beforeAll(async () => {
    await db.dropDatabase()
    await syncDataSchemas(db, [version.requests], version.logger)

    vi.useFakeTimers({ toFake: ['Date'] })
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
    vi.useRealTimers()
  })

  beforeEach(() => db.collection(collectionName).deleteMany({}))

  describe('createRequestRecord', () => {
    it('stores who sent the request, where to, and its body as sent, with its hash', async () => {
      const now = new Date()

      const result = await createRequestRecord(db, request)

      const recordInDb = await db
        .collection(collectionName)
        .findOne({ requestId: request.requestId })
      expect(recordInDb).toEqual(result)
      expect(recordInDb).toEqual({
        _id: expect.any(ObjectId),
        requestId: request.requestId,
        orgId: request.orgId,
        ...forwardedClient,
        method: 'POST',
        path: '/beta-3/movements/{movementId}/collection',
        params: { movementId: '26ABC123' },
        createdAt: now,
        payload: expect.anything(),
        payloadHash: hashPayload(request.payload)
      })
      expect(fromPayload(recordInDb.payload)).toEqual(request.payload)
    })

    it('stores a null client name when it is not known', async () => {
      await createRequestRecord(db, { ...request, clientName: null })

      expect(await findRequestRecord(db, request.requestId)).toMatchObject({
        clientName: null
      })
    })

    it('rejects a requestId already stored, keeping the first', async () => {
      const first = await createRequestRecord(db, request)

      await expect(
        createRequestRecord(db, { ...request, payload: {} })
      ).rejects.toMatchObject({ code: 11000 })

      expect(await db.collection(collectionName).find({}).toArray()).toEqual([
        first
      ])
    })

    it('is rejected by MongoDB when it does not match the DB schema', async () => {
      await expect(
        createRequestRecord(db, { ...request, clientId: undefined })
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

      await expect(createRequestRecord(failingDb, request)).rejects.toThrow(
        mockError.message
      )
    })
  })

  describe('findRequestRecord', () => {
    it('finds a stored request by its requestId', async () => {
      const stored = await createRequestRecord(db, request)

      expect(await findRequestRecord(db, request.requestId)).toEqual(stored)
    })

    it('returns null when none is stored', async () => {
      expect(await findRequestRecord(db, 'unknown')).toBeNull()
    })
  })
})
