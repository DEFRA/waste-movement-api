import { withTransaction } from './with-transaction.js'

/**
 * Stores a request and what it created together, in one transaction: the
 * request document first, then whatever `work` writes with the session it's
 * given. If `work` fails, e.g. on a duplicate key, neither is stored, so
 * only a request that created something is kept. A transient failure (e.g. a
 * primary election) re-runs the transaction, and a commit whose result is
 * unknown is retried, both by the driver (see withTransaction).
 *
 * @template T
 * @param {import('mongodb').MongoClient} mongoClient
 * @param {import('mongodb').Db} db
 * @param {{ createRequestRecord: (db: import('mongodb').Db, request: import('./request-store.js').StoredRequest, options: { session: import('mongodb').ClientSession }) => Promise<unknown> }} requests -
 * the version's request data access
 * @param {import('./request-store.js').StoredRequest} request
 * @param {(session: import('mongodb').ClientSession) => Promise<T>} work
 * @returns {Promise<T>} what `work` returned
 */
export const recordRequest = (mongoClient, db, requests, request, work) =>
  withTransaction(mongoClient, async (session) => {
    await requests.createRequestRecord(db, request, { session })
    return work(session)
  })
