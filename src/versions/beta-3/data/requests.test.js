import { MongoClient, ObjectId } from 'mongodb'
import { DocumentValidationError } from '#/common/data/document-store.js'
import { fromPayload, hashPayload } from '#/common/data/payload.js'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { forwardedClient } from '#test/data/organisation-headers.js'
import { collectionName as versionCollectionName, version } from '../index.js'

const collectionName = versionCollectionName('requests')

const { createRequestRecord, findMovementRequest, findRequestRecord } =
  version.requests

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

  describe('findMovementRequest', () => {
    const cancellation = {
      ...request,
      requestId: 'b9c8d7e6-f5a4-4b3c-8d2e-1f0a9b8c7d6e',
      method: 'DELETE',
      payload: null
    }
    const sent = {
      orgId: request.orgId,
      method: 'DELETE',
      path: '/beta-3/movements/{movementId}/collection',
      movementId: '26ABC123'
    }

    it('finds the request the organisation sent to the route for the Movement', async () => {
      await createRequestRecord(db, request)
      const stored = await createRequestRecord(db, cancellation)

      expect(await findMovementRequest(db, sent)).toEqual(stored)
    })

    it('finds the latest, when there are several', async () => {
      await createRequestRecord(db, cancellation)
      const latest = await createRequestRecord(db, {
        ...cancellation,
        requestId: 'c0d1e2f3-a4b5-4c6d-8e7f-9a0b1c2d3e4f'
      })

      expect(await findMovementRequest(db, sent)).toEqual(latest)
    })

    it.each([
      ['another organisation', { orgId: 'another-org' }],
      ['another method', { method: 'PUT' }],
      ['another route', { path: '/beta-3/movements/{movementId}' }],
      ['another Movement', { params: { movementId: '26ABC124' } }]
    ])('returns null for a request from %s', async (_, differs) => {
      await createRequestRecord(db, { ...cancellation, ...differs })

      expect(await findMovementRequest(db, sent)).toBeNull()
    })
  })
})
