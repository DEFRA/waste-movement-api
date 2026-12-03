import path from 'node:path'
import { Binary, MongoClient, ObjectId } from 'mongodb'
import { loadDataSchemas } from './data-schemas.js'
import { DocumentValidationError } from './document-store.js'
import { entityStore } from './entity-store.js'
import { syncDataSchemas } from './sync-data-schemas.js'

const { widget } = loadDataSchemas(
  path.join(import.meta.dirname, 'test-fixtures')
)

const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() }

// A widget's fields, besides its _id
const fields = {
  count: 3,
  createdAt: new Date(),
  payload: new Binary(Buffer.from('{}')),
  isOpen: true,
  tags: ['a'],
  owner: { name: 'Ann' }
}

describe('entityStore', () => {
  const store = entityStore('entity-store-test', widget, logger)

  describe('newDocument', () => {
    beforeAll(() => vi.useFakeTimers({ toFake: ['Date'] }))
    afterAll(() => vi.useRealTimers())

    test('stamps the envelope: a new _id, revision 0 and the same createdAt and updatedAt', () => {
      const now = new Date()

      expect(
        store.newDocument({ orgId: 'org', requestId: 'request' }, { a: 1 })
      ).toEqual({
        _id: expect.any(ObjectId),
        orgId: 'org',
        requestId: 'request',
        revision: 0,
        createdAt: now,
        updatedAt: now,
        a: 1
      })
    })

    test('gives every document its own _id', () => {
      const envelope = { orgId: 'org', requestId: 'request' }

      expect(store.newDocument(envelope, {})._id).not.toEqual(
        store.newDocument(envelope, {})._id
      )
    })
  })

  describe('writes', () => {
    // Connects on its first operation
    const client = new MongoClient(process.env.MONGO_URI)
    const db = client.db('entity-store-test')

    beforeAll(async () => {
      await db.dropDatabase()
      // MongoDB checks every write against the collection's validator
      await syncDataSchemas(db, [store], logger)
    })

    afterAll(async () => {
      await db.dropDatabase()
      await client.close()
    })

    beforeEach(() => db.collection('entity-store-test').deleteMany({}))

    const widgetDocument = () => ({ _id: new ObjectId(), ...fields })

    test('inserts a document that matches the schema', async () => {
      const document = widgetDocument()

      await store.insertOne(db, document)

      expect(
        await db.collection('entity-store-test').findOne({ _id: document._id })
      ).toEqual(document)
    })

    test('is a DocumentValidationError naming the field, never its value, when MongoDB rejects one', async () => {
      const error = await store
        .insertOne(db, { ...widgetDocument(), count: 'secret' })
        .catch((e) => e)

      expect(error).toBeInstanceOf(DocumentValidationError)
      expect(JSON.stringify(error.details)).toContain('"propertyName":"count"')
      expect(JSON.stringify(error.details)).not.toContain('secret')
      expect(logger.error).toHaveBeenCalledWith(
        { collection: 'entity-store-test', details: error.details },
        error.message
      )
      expect(await db.collection('entity-store-test').countDocuments()).toBe(0)
    })

    test('stores none of an insertMany in a transaction when MongoDB rejects one', async () => {
      const session = client.startSession()

      const error = await session
        .withTransaction(() =>
          store.insertMany(
            db,
            [widgetDocument(), { ...widgetDocument(), count: 'secret' }],
            { session }
          )
        )
        .catch((e) => e)
        .finally(() => session.endSession())

      expect(error).toBeInstanceOf(DocumentValidationError)
      expect(JSON.stringify(error.details)).toContain('"propertyName":"count"')
      expect(await db.collection('entity-store-test').countDocuments()).toBe(0)
    })

    test('passes any other error through', async () => {
      const document = widgetDocument()
      await store.insertOne(db, document)

      await expect(store.insertOne(db, document)).rejects.toMatchObject({
        code: 11000
      })
    })
  })
})
