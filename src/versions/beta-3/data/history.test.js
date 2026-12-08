import { MongoClient, ObjectId } from 'mongodb'
import { syncDataSchemas } from '#/common/data/sync-data-schemas.js'
import { version } from '../index.js'

const { history } = version
const { findEntityHistory, findRevisionEntry, findRequestHistory } = history

const entry = (fields) => ({
  _id: new ObjectId(),
  entityType: 'delivery',
  entityId: new ObjectId(),
  revision: 0,
  action: 'created',
  requestId: 'request-1',
  reason: 'Created',
  createdAt: new Date('2026-01-15T14:02:11Z'),
  ...fields
})

describe('history data', () => {
  // Connects on its first operation
  const client = new MongoClient(process.env.MONGO_URI)
  const db = client.db(`${version.apiVersion}-history-data-test`)
  const entries = db.collection(history.collectionName)

  beforeAll(async () => {
    await db.dropDatabase()
    await syncDataSchemas(db, [history], version.logger)
  })

  afterAll(async () => {
    await db.dropDatabase()
    await client.close()
  })

  beforeEach(() => entries.deleteMany({}))

  describe('findEntityHistory', () => {
    test("finds one document's entries, oldest revision first", async () => {
      const entityId = new ObjectId()
      const created = entry({ entityId })
      const updated = entry({
        entityId,
        revision: 1,
        action: 'updated',
        requestId: 'request-2',
        reason: 'Wrong waste weight'
      })
      await entries.insertMany([
        updated,
        created,
        entry({ entityType: 'receipt', entityId }),
        entry()
      ])

      expect(await findEntityHistory(db, 'delivery', entityId)).toEqual([
        created,
        updated
      ])
    })

    test('is empty when the document has no entries', async () => {
      expect(await findEntityHistory(db, 'delivery', new ObjectId())).toEqual(
        []
      )
    })
  })

  describe('findRevisionEntry', () => {
    test('finds the entry for one revision of one document', async () => {
      const entityId = new ObjectId()
      const updated = entry({
        entityType: 'movement',
        entityId,
        revision: 1,
        action: 'updated'
      })
      await entries.insertMany([
        entry({ entityType: 'movement', entityId }),
        updated,
        entry({ entityId, revision: 1 })
      ])

      expect(await findRevisionEntry(db, 'movement', entityId, 1)).toEqual(
        updated
      )
    })

    test('is null when there is no entry for that revision', async () => {
      expect(
        await findRevisionEntry(db, 'movement', new ObjectId(), 0)
      ).toBeNull()
    })
  })

  describe('findRequestHistory', () => {
    test('finds every entry one request wrote', async () => {
      const written = [entry(), entry(), entry({ entityType: 'receipt' })]
      await entries.insertMany(written)
      await entries.insertOne(entry({ requestId: 'request-2' }))

      const found = await findRequestHistory(db, 'request-1')

      expect(found).toHaveLength(written.length)
      expect(found).toEqual(expect.arrayContaining(written))
    })

    test('is empty when the request wrote nothing', async () => {
      expect(await findRequestHistory(db, 'unknown')).toEqual([])
    })
  })

  test('MongoDB rejects a second entry for the same revision of a document', async () => {
    const first = entry()
    await entries.insertOne(first)

    await expect(
      entries.insertOne(entry({ entityId: first.entityId }))
    ).rejects.toMatchObject({ code: 11000 })
  })
})
