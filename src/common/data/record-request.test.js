import { MongoClient } from 'mongodb'
import { recordRequest } from './record-request.js'

describe('recordRequest', () => {
  // Connects on its first operation. The shared in-memory MongoDB is a
  // replica set, so it supports transactions.
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db('record-request-test')
  const requestsCollection = db.collection('requests')
  const thingsCollection = db.collection('things')

  // A stand-in for a version's request data access
  const requests = {
    createRequestRecord: (database, { requestId, payload }, options) =>
      database.collection('requests').insertOne({ requestId, payload }, options)
  }
  const request = { requestId: 'request-1', payload: { a: 1 } }

  const insertThing = (session, thing = { name: 'thing' }) =>
    thingsCollection.insertOne(thing, { session })

  beforeAll(async () => {
    await db.dropDatabase()
    await requestsCollection.createIndex({ requestId: 1 }, { unique: true })
    await thingsCollection.createIndex({ name: 1 }, { unique: true })
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
  })

  beforeEach(async () => {
    await requestsCollection.deleteMany({})
    await thingsCollection.deleteMany({})
  })

  test('stores the request and what it created together, returning what work returned', async () => {
    const result = await recordRequest(client, db, requests, request, () =>
      Promise.resolve('created')
    )

    expect(result).toBe('created')
    expect(await requestsCollection.countDocuments(request)).toBe(1)
  })

  test('passes work the session of the transaction the request is in', async () => {
    await recordRequest(client, db, requests, request, (session) =>
      insertThing(session)
    )

    expect(await requestsCollection.countDocuments()).toBe(1)
    expect(await thingsCollection.countDocuments()).toBe(1)
  })

  test('stores neither when work fails, e.g. on a duplicate key', async () => {
    await thingsCollection.insertOne({ name: 'taken' })

    await expect(
      recordRequest(client, db, requests, request, (session) =>
        insertThing(session, { name: 'taken' })
      )
    ).rejects.toMatchObject({ code: 11000 })

    expect(await requestsCollection.countDocuments()).toBe(0)
    expect(await thingsCollection.countDocuments()).toBe(1)
  })

  test('is a duplicate key error, running no work, when the request is already stored', async () => {
    await recordRequest(client, db, requests, request, async () => {})
    const work = vi.fn()

    await expect(
      recordRequest(client, db, requests, request, work)
    ).rejects.toMatchObject({ code: 11000 })

    expect(work).not.toHaveBeenCalled()
    expect(await requestsCollection.countDocuments()).toBe(1)
  })
})
