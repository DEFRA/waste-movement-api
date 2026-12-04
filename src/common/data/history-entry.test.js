import { ObjectId } from 'mongodb'
import { ACTION, CREATED_REASON, newEntry } from './history-entry.js'

describe('newEntry', () => {
  const document = {
    _id: new ObjectId(),
    orgId: 'org',
    requestId: 'request',
    revision: 0,
    createdAt: new Date('2026-01-15T09:00:00Z'),
    updatedAt: new Date('2026-01-15T09:31:02Z'),
    deliveryId: '25KMT4Z9'
  }

  test('records what happened to the document, at its revision, because of its request, and none of its state', () => {
    expect(
      newEntry('delivery', document, ACTION.CREATED, CREATED_REASON)
    ).toEqual({
      _id: expect.any(ObjectId),
      entityType: 'delivery',
      entityId: document._id,
      revision: 0,
      action: 'created',
      requestId: 'request',
      reason: 'Created',
      createdAt: document.updatedAt
    })
  })

  test('records the reason the user gave for the change', () => {
    expect(
      newEntry(
        'delivery',
        { ...document, revision: 1 },
        ACTION.UPDATED,
        'Wrong waste weight'
      )
    ).toMatchObject({
      action: 'updated',
      revision: 1,
      reason: 'Wrong waste weight'
    })
  })

  test("takes createdAt from the document's updatedAt, not its createdAt", () => {
    expect(
      newEntry('delivery', document, ACTION.CREATED, CREATED_REASON).createdAt
    ).toBe(document.updatedAt)
  })

  test('gives every entry its own _id', () => {
    expect(
      newEntry('delivery', document, ACTION.CREATED, CREATED_REASON)._id
    ).not.toEqual(
      newEntry('delivery', document, ACTION.CREATED, CREATED_REASON)._id
    )
  })
})

describe('ACTION', () => {
  test('is every change an entry can record', () => {
    expect(Object.values(ACTION)).toEqual(['created', 'updated', 'cancelled'])
  })
})
