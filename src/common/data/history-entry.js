import { ObjectId } from 'mongodb'

/**
 * What a history entry says happened to its document: `created` by a `POST`,
 * `updated` by a `PUT` and `cancelled` by a `DELETE`. `cancelled` is the same
 * whether the document is kept and marked cancelled (a Movement or Delivery)
 * or removed (a Collection or Receipt).
 */
export const ACTION = Object.freeze({
  CREATED: 'created',
  UPDATED: 'updated',
  CANCELLED: 'cancelled'
})

/**
 * The reason a `created` entry gives: a `POST` sends no `x-reason`, as
 * creating a document needs no explaining.
 */
export const CREATED_REASON = 'Created'

/**
 * One change to one entity's document, as its history entry: what happened,
 * to which document, at which revision, because of which request, and why. It
 * holds no entity state, and no actor: who sent the request, and what they
 * sent, is on the request, found by `requestId`. Only entityStore writes
 * entries, in the same transaction as the change; an entry is inserted once
 * and never changed. A duplicate on the history's unique index can't happen:
 * see "Risk accepted" under "History is event-only" in docs/decisions.md.
 *
 * @param {string} entityType - e.g. 'delivery'
 * @param {{ _id: ObjectId, revision: number, requestId: string, updatedAt: Date }} document -
 * the live document as this change left it, with the `requestId` of the
 * request that made the change: its own for a create, the changing
 * request's otherwise (see entityStore's reviseOne)
 * @param {string} action - one of ACTION
 * @param {string} reason - why the user made the change: the `x-reason`
 * header every `PUT` and `DELETE` sends, or CREATED_REASON for `created`
 */
export const newEntry = (entityType, document, action, reason) => ({
  _id: new ObjectId(),
  entityType,
  entityId: document._id,
  revision: document.revision,
  action,
  requestId: document.requestId,
  reason,
  // The document's own time, so the two can never disagree
  createdAt: document.updatedAt
})
