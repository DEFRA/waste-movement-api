import path from 'node:path'
import { Binary, MongoClient, ObjectId } from 'mongodb'
import { loadDataSchemas } from './data-schemas.js'
import { documentStore, DocumentValidationError } from './document-store.js'
import {
  ConcurrentChangeError,
  entityStore,
  MissingTransactionError
} from './entity-store.js'
import { syncDataSchemas } from './sync-data-schemas.js'
import { withTransaction } from './with-transaction.js'

const { widget } = loadDataSchemas(
  path.join(import.meta.dirname, 'test-fixtures')
)

const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn() }

// Any entry is accepted: entity-store's job is to write them, history's
// schema is the version's
const historySchema = {
  name: 'history',
  schema: { bsonType: 'object' },
  indexes: []
}

const envelope = { orgId: 'org', requestId: 'request' }

// A widget's business fields
const fields = {
  count: 3,
  payload: new Binary(Buffer.from('{}')),
  isOpen: true,
  tags: ['a'],
  owner: { name: 'Ann' }
}

describe('entityStore', () => {
  const history = documentStore(
    'entity-store-test-history',
    historySchema,
    logger
  )
  const store = entityStore('entity-store-test', widget, logger, {
    entityType: 'widget',
    history
  })

  describe('newDocument', () => {
    beforeAll(() => vi.useFakeTimers({ toFake: ['Date'] }))
    afterAll(() => vi.useRealTimers())

    test('stamps the envelope: a new _id, revision 0 and the same createdAt and updatedAt', () => {
      const now = new Date()

      expect(store.newDocument(envelope, { a: 1 })).toEqual({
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
      expect(store.newDocument(envelope, {})._id).not.toEqual(
        store.newDocument(envelope, {})._id
      )
    })
  })

  describe('writes', () => {
    // Connects on its first operation. The shared in-memory MongoDB is a
    // replica set, so it supports transactions.
    const client = new MongoClient(process.env.MONGO_URI)
    const db = client.db('entity-store-test')
    const widgets = db.collection('entity-store-test')
    const entries = db.collection('entity-store-test-history')

    // As recordRequest runs them
    const inTransaction = (work) =>
      withTransaction(client, (session) => work({ session }))

    const stored = async () => ({
      widgets: await widgets.countDocuments(),
      entries: await entries.countDocuments()
    })

    const newWidget = (overrides = {}) =>
      store.newDocument(envelope, { ...fields, ...overrides })

    const createdEntry = (document) => ({
      _id: expect.any(ObjectId),
      entityType: 'widget',
      entityId: document._id,
      revision: 0,
      action: 'created',
      requestId: 'request',
      reason: 'Created',
      createdAt: document.updatedAt
    })

    beforeAll(async () => {
      await db.dropDatabase()
      // MongoDB checks every write against the collection's validator
      await syncDataSchemas(db, [store, history], logger)
    })

    afterAll(async () => {
      await db.dropDatabase()
      await client.close()
    })

    beforeEach(async () => {
      await widgets.deleteMany({})
      await entries.deleteMany({})
    })

    describe('insertOne', () => {
      test('inserts a document that matches the schema, and its created entry', async () => {
        const document = newWidget()

        await inTransaction((options) => store.insertOne(db, document, options))

        expect(await widgets.findOne({ _id: document._id })).toEqual(document)
        expect(await entries.find({}).toArray()).toEqual([
          createdEntry(document)
        ])
      })

      test('writes both in the session it is given', async () => {
        await expect(
          inTransaction(async (options) => {
            await store.insertOne(db, newWidget(), options)
            throw new Error('Aborted')
          })
        ).rejects.toThrow('Aborted')

        expect(await stored()).toEqual({ widgets: 0, entries: 0 })
      })

      test('is a MissingTransactionError, writing nothing, without a session', async () => {
        await expect(store.insertOne(db, newWidget())).rejects.toBeInstanceOf(
          MissingTransactionError
        )
        await expect(
          store.insertOne(db, newWidget(), {})
        ).rejects.toBeInstanceOf(MissingTransactionError)

        expect(await stored()).toEqual({ widgets: 0, entries: 0 })
      })

      test('is a MissingTransactionError, writing nothing, with a session not in a transaction', async () => {
        const session = client.startSession()
        try {
          await expect(
            store.insertOne(db, newWidget(), { session })
          ).rejects.toBeInstanceOf(MissingTransactionError)
        } finally {
          await session.endSession()
        }

        expect(await stored()).toEqual({ widgets: 0, entries: 0 })
      })

      test('is a DocumentValidationError naming the field, never its value, when MongoDB rejects one', async () => {
        const error = await inTransaction((options) =>
          store.insertOne(db, newWidget({ count: 'secret' }), options)
        ).catch((e) => e)

        expect(error).toBeInstanceOf(DocumentValidationError)
        expect(JSON.stringify(error.details)).toContain(
          '"propertyName":"count"'
        )
        expect(JSON.stringify(error.details)).not.toContain('secret')
        expect(logger.error).toHaveBeenCalledWith(
          { collection: 'entity-store-test', details: error.details },
          error.message
        )
        expect(await stored()).toEqual({ widgets: 0, entries: 0 })
      })

      test('passes any other error through', async () => {
        const document = newWidget()
        await inTransaction((options) => store.insertOne(db, document, options))

        await expect(
          inTransaction((options) => store.insertOne(db, document, options))
        ).rejects.toMatchObject({ code: 11000 })
        expect(await stored()).toEqual({ widgets: 1, entries: 1 })
      })
    })

    describe('reviseOne', () => {
      const change = {
        action: 'updated',
        requestId: 'updating-request',
        reason: 'Counted again'
      }

      // A stored widget, as read
      const storedWidget = async () => {
        const document = newWidget()
        await inTransaction((options) => store.insertOne(db, document, options))
        return document
      }

      const revise = (current, revisedFields = { count: 4 }) =>
        inTransaction((options) =>
          store.reviseOne(db, current, revisedFields, change, options)
        )

      beforeAll(() => vi.useFakeTimers({ toFake: ['Date'] }))
      afterAll(() => vi.useRealTimers())

      test("sets the fields on the next revision, keeping the creating request's requestId", async () => {
        const current = await storedWidget()
        vi.advanceTimersByTime(1000)

        const revised = await revise(current)

        expect(revised).toEqual({
          ...current,
          count: 4,
          revision: 1,
          updatedAt: new Date()
        })
        expect(await widgets.findOne({ _id: current._id })).toEqual(revised)
      })

      test("writes the next revision's entry, with the changing request and its reason", async () => {
        const current = await storedWidget()

        const revised = await revise(current)

        expect(await entries.find({ revision: 1 }).toArray()).toEqual([
          {
            _id: expect.any(ObjectId),
            entityType: 'widget',
            entityId: current._id,
            revision: 1,
            action: 'updated',
            requestId: 'updating-request',
            reason: 'Counted again',
            createdAt: revised.updatedAt
          }
        ])
      })

      test('is a ConcurrentChangeError, writing nothing, when the revision read is no longer stored', async () => {
        const current = await storedWidget()
        const afterFirst = await revise(current)

        await expect(revise(current, { count: 5 })).rejects.toBeInstanceOf(
          ConcurrentChangeError
        )

        expect(await widgets.findOne({ _id: current._id })).toEqual(afterFirst)
        expect(await stored()).toEqual({ widgets: 1, entries: 2 })
      })

      test('is a 409', () => {
        expect(new ConcurrentChangeError()).toMatchObject({
          name: 'ConcurrentChangeError',
          statusCode: 409
        })
      })

      test('writes both in the session it is given', async () => {
        const current = await storedWidget()

        await expect(
          inTransaction(async (options) => {
            await store.reviseOne(db, current, { count: 4 }, change, options)
            throw new Error('Aborted')
          })
        ).rejects.toThrow('Aborted')

        expect(await widgets.findOne({ _id: current._id })).toEqual(current)
        expect(await stored()).toEqual({ widgets: 1, entries: 1 })
      })

      test('is a MissingTransactionError, writing nothing, without a session in a transaction', async () => {
        const current = await storedWidget()

        await expect(
          store.reviseOne(db, current, { count: 4 }, change)
        ).rejects.toBeInstanceOf(MissingTransactionError)

        expect(await widgets.findOne({ _id: current._id })).toEqual(current)
      })

      test('is a DocumentValidationError, writing nothing, when MongoDB rejects the change', async () => {
        const current = await storedWidget()

        await expect(
          revise(current, { count: 'secret' })
        ).rejects.toBeInstanceOf(DocumentValidationError)

        expect(await widgets.findOne({ _id: current._id })).toEqual(current)
        expect(await stored()).toEqual({ widgets: 1, entries: 1 })
      })
    })

    describe('removeOne', () => {
      const change = {
        action: 'cancelled',
        requestId: 'cancelling-request',
        reason: 'Recorded by mistake'
      }

      // A stored widget, as read
      const storedWidget = async () => {
        const document = newWidget()
        await inTransaction((options) => store.insertOne(db, document, options))
        return document
      }

      const remove = (current) =>
        inTransaction((options) =>
          store.removeOne(db, current, change, options)
        )

      beforeAll(() => vi.useFakeTimers({ toFake: ['Date'] }))
      afterAll(() => vi.useRealTimers())

      test('removes the document, returning the revision it would have been', async () => {
        const current = await storedWidget()
        vi.advanceTimersByTime(1000)

        const removed = await remove(current)

        expect(removed).toEqual({
          ...current,
          revision: 1,
          updatedAt: new Date()
        })
        expect(await widgets.findOne({ _id: current._id })).toBeNull()
      })

      test("writes the next revision's entry, which outlives the document", async () => {
        const current = await storedWidget()

        const removed = await remove(current)

        expect(await entries.find({ revision: 1 }).toArray()).toEqual([
          {
            _id: expect.any(ObjectId),
            entityType: 'widget',
            entityId: current._id,
            revision: 1,
            action: 'cancelled',
            requestId: 'cancelling-request',
            reason: 'Recorded by mistake',
            createdAt: removed.updatedAt
          }
        ])
        expect(await stored()).toEqual({ widgets: 0, entries: 2 })
      })

      test('is a ConcurrentChangeError, writing nothing, when the revision read is no longer stored', async () => {
        const current = await storedWidget()
        const revised = await inTransaction((options) =>
          store.reviseOne(
            db,
            current,
            { count: 4 },
            { ...change, action: 'updated' },
            options
          )
        )

        await expect(remove(current)).rejects.toBeInstanceOf(
          ConcurrentChangeError
        )

        expect(await widgets.findOne({ _id: current._id })).toEqual(revised)
        expect(await stored()).toEqual({ widgets: 1, entries: 2 })
      })

      test('is a ConcurrentChangeError, writing nothing, when it is already removed', async () => {
        const current = await storedWidget()
        await remove(current)

        await expect(remove(current)).rejects.toBeInstanceOf(
          ConcurrentChangeError
        )

        expect(await stored()).toEqual({ widgets: 0, entries: 2 })
      })

      test('writes both in the session it is given', async () => {
        const current = await storedWidget()

        await expect(
          inTransaction(async (options) => {
            await store.removeOne(db, current, change, options)
            throw new Error('Aborted')
          })
        ).rejects.toThrow('Aborted')

        expect(await widgets.findOne({ _id: current._id })).toEqual(current)
        expect(await stored()).toEqual({ widgets: 1, entries: 1 })
      })

      test('is a MissingTransactionError, removing nothing, without a session in a transaction', async () => {
        const current = await storedWidget()

        await expect(
          store.removeOne(db, current, change)
        ).rejects.toBeInstanceOf(MissingTransactionError)

        expect(await widgets.findOne({ _id: current._id })).toEqual(current)
      })
    })

    describe('insertMany', () => {
      test('inserts the documents and one created entry each', async () => {
        const documents = [newWidget(), newWidget(), newWidget()]

        await inTransaction((options) =>
          store.insertMany(db, documents, { ...options, ordered: true })
        )

        expect(await widgets.find({}).toArray()).toEqual(documents)
        const written = await entries.find({}).toArray()
        expect(written).toHaveLength(documents.length)
        expect(written).toEqual(
          expect.arrayContaining(documents.map(createdEntry))
        )
      })

      test('writes them all in the session it is given', async () => {
        await expect(
          inTransaction(async (options) => {
            await store.insertMany(db, [newWidget(), newWidget()], options)
            throw new Error('Aborted')
          })
        ).rejects.toThrow('Aborted')

        expect(await stored()).toEqual({ widgets: 0, entries: 0 })
      })

      test('is a MissingTransactionError, writing nothing, without a session in a transaction', async () => {
        await expect(
          store.insertMany(db, [newWidget()], { ordered: true })
        ).rejects.toBeInstanceOf(MissingTransactionError)

        const session = client.startSession()
        try {
          await expect(
            store.insertMany(db, [newWidget()], { session })
          ).rejects.toBeInstanceOf(MissingTransactionError)
        } finally {
          await session.endSession()
        }

        expect(await stored()).toEqual({ widgets: 0, entries: 0 })
      })

      test('stores none of them, nor any entry, when MongoDB rejects one', async () => {
        const error = await inTransaction((options) =>
          store.insertMany(
            db,
            [newWidget(), newWidget({ count: 'secret' })],
            options
          )
        ).catch((e) => e)

        expect(error).toBeInstanceOf(DocumentValidationError)
        expect(JSON.stringify(error.details)).toContain(
          '"propertyName":"count"'
        )
        expect(await stored()).toEqual({ widgets: 0, entries: 0 })
      })
    })
  })
})
