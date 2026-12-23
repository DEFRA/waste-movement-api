import { HTTP_STATUS } from '@defra/waste-movement-utils'
import {
  AlreadyStoredError,
  MissingRequestError,
  insertOnce
} from './insert-once.js'
import { hashPayload } from './payload.js'

const duplicateKeyError = () =>
  Object.assign(new Error('E11000 duplicate key error'), { code: 11000 })

const request = { orgId: 'org', payload: { b: 1, a: 2 } }
const conflictMessage = 'Already recorded'

describe('insertOnce', () => {
  const logger = { info: vi.fn(), error: vi.fn() }

  // The stored entity refers to its request, which holds the hash
  const run = ({ insert, storedRequest }) =>
    insertOnce(logger, {
      insert,
      findStored: vi.fn().mockResolvedValue({ requestId: 'stored' }),
      findRequest: vi.fn(async (requestId) =>
        requestId === 'stored' ? storedRequest : null
      ),
      request,
      conflictMessage,
      context: { movementId: 'm' }
    })

  test('inserts when the key is free, returning what was inserted', async () => {
    const inserted = { requestId: 'new' }
    const insert = vi.fn().mockResolvedValue(inserted)

    await expect(run({ insert })).resolves.toBe(inserted)

    expect(insert).toHaveBeenCalledTimes(1)
  })

  test('succeeds without storing again, returning what is stored, when the same request is stored, whatever its key order', async () => {
    const storedRequest = {
      orgId: 'org',
      payloadHash: hashPayload({ a: 2, b: 1 })
    }

    await expect(
      run({
        insert: vi.fn().mockRejectedValue(duplicateKeyError()),
        storedRequest
      })
    ).resolves.toEqual({ requestId: 'stored' })
  })

  test.for([
    ['a different payload', { orgId: 'org', payloadHash: hashPayload({}) }],
    [
      "another organisation's",
      { orgId: 'other', payloadHash: hashPayload(request.payload) }
    ]
  ])('is an AlreadyStoredError, a 409, for %s', async ([, storedRequest]) => {
    const error = await run({
      insert: vi.fn().mockRejectedValue(duplicateKeyError()),
      storedRequest
    }).catch((e) => e)

    expect(error).toBeInstanceOf(AlreadyStoredError)
    expect(error).toMatchObject({
      message: conflictMessage,
      statusCode: HTTP_STATUS.CONFLICT
    })
  })

  test('is a 409 when the key is taken but nothing is found holding it', async () => {
    const error = await insertOnce(logger, {
      insert: vi.fn().mockRejectedValue(duplicateKeyError()),
      findStored: vi.fn().mockResolvedValue(null),
      findRequest: vi.fn(),
      request,
      conflictMessage
    }).catch((e) => e)

    expect(error).toBeInstanceOf(AlreadyStoredError)
  })

  test('is a MissingRequestError, a 500, when the stored entity has no request', async () => {
    const error = await run({
      insert: vi.fn().mockRejectedValue(duplicateKeyError()),
      storedRequest: null
    }).catch((e) => e)

    expect(error).toBeInstanceOf(MissingRequestError)
    expect(error.statusCode).toBeUndefined()
    expect(logger.error).toHaveBeenCalledWith(
      { movementId: 'm', requestId: 'stored' },
      error.message
    )
  })

  test('throws any other error as is', async () => {
    const failure = new Error('Database connection failed')

    await expect(
      run({ insert: vi.fn().mockRejectedValue(failure) })
    ).rejects.toBe(failure)
  })
})
