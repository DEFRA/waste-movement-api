import Hapi from '@hapi/hapi'
import { conflict } from '@hapi/boom'
import { getTraceId } from '@defra/hapi-tracing'
import { betaHandler } from './beta-handler.js'
import { recordRequest } from './data/record-request.js'
import { CLIENT_ID_HEADER, CLIENT_NAME_HEADER } from './client.js'
import { ORGANISATION_ID_HEADER } from './organisation.js'

vi.mock('@defra/hapi-tracing', () => ({ getTraceId: vi.fn() }))
vi.mock('./data/record-request.js', () => ({ recordRequest: vi.fn() }))

const version = { requests: { createRequestRecord: vi.fn() } }
// Stand-ins for what the mongodb plugin puts on every request
const mongoClient = { name: 'mongo-client' }
const db = { name: 'db' }
const headers = {
  [ORGANISATION_ID_HEADER]: 'org-1',
  [CLIENT_ID_HEADER]: 'client-1',
  [CLIENT_NAME_HEADER]: 'Acme%20Software'
}

// A server with one route per method, all handled by `handle`
const serverWith = async (handle) => {
  const server = Hapi.server()
  server.decorate('request', 'mongoClient', () => mongoClient, { apply: true })
  server.decorate('request', 'db', () => db, { apply: true })
  server.route(
    ['GET', 'POST', 'PUT', 'DELETE'].map((method) => ({
      method,
      path: '/things/{id}',
      handler: betaHandler(version, handle)
    }))
  )
  await server.initialize()
  return server
}

describe('betaHandler', () => {
  beforeEach(() => {
    vi.mocked(getTraceId).mockReturnValue('trace-1')
    vi.mocked(recordRequest).mockImplementation(
      async (_client, _db, _requests, _request, work) => work('session-1')
    )
  })

  it('gives the handler who sent the request', async () => {
    const handle = vi.fn(({ respond }) => respond(null))
    const server = await serverWith(handle)

    await server.inject({ method: 'GET', url: '/things/1', headers })

    expect(handle).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: 'trace-1',
        orgId: 'org-1',
        client: { clientId: 'client-1', clientName: 'Acme Software' }
      })
    )
  })

  it('makes up a request ID when there is no trace ID', async () => {
    vi.mocked(getTraceId).mockReturnValue(null)
    const server = await serverWith(({ respond }) => respond(null))

    const response = await server.inject({
      method: 'GET',
      url: '/things/1',
      headers
    })

    expect(response.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('replies to a GET with a 200, the data with its meta and x-request-id', async () => {
    const meta = { revision: 1 }
    const server = await serverWith(({ respond }) =>
      respond({ id: '1' }, { meta })
    )

    const response = await server.inject({
      method: 'GET',
      url: '/things/1',
      headers
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['x-request-id']).toBe('trace-1')
    expect(response.result).toEqual({ data: { id: '1' }, meta })
  })

  it.each([
    ['POST', 201],
    ['PUT', 200]
  ])(
    'replies to a %s with %i, the data with validation and x-request-id',
    async (method, status) => {
      const server = await serverWith(({ respond }) =>
        respond({ id: '1' }, { message: 'Done' })
      )

      const response = await server.inject({
        method,
        url: '/things/1',
        headers
      })

      expect(response.statusCode).toBe(status)
      expect(response.statusMessage).toBe('Done')
      expect(response.headers['x-request-id']).toBe('trace-1')
      expect(response.result).toEqual({
        data: { id: '1' },
        validation: { warnings: [] }
      })
    }
  )

  it('replies to a DELETE with a 204 and no body', async () => {
    const server = await serverWith(({ respond }) => respond())

    const response = await server.inject({
      method: 'DELETE',
      url: '/things/1',
      headers
    })

    expect(response.statusCode).toBe(204)
    expect(response.payload).toBe('')
    expect(response.headers['x-request-id']).toBe('trace-1')
  })

  it('sets the journey the handler gives', async () => {
    const server = await serverWith(({ respond }) =>
      respond(null, { journey: [{ movementId: 'M1' }] })
    )

    const response = await server.inject({
      method: 'POST',
      url: '/things/1',
      headers
    })

    expect(response.request.app.journey).toEqual([{ movementId: 'M1' }])
  })

  it('stores the request with what the handler writes', async () => {
    const server = await serverWith(async ({ record, respond }) => {
      const written = await record(async (session) => ({ session }))
      return respond(written)
    })

    const response = await server.inject({
      method: 'POST',
      url: '/things/1',
      headers,
      payload: { name: 'thing' }
    })

    expect(response.result.data).toEqual({ session: 'session-1' })
    expect(recordRequest).toHaveBeenCalledWith(
      mongoClient,
      db,
      version.requests,
      expect.objectContaining({
        requestId: 'trace-1',
        orgId: 'org-1',
        clientId: 'client-1',
        method: 'POST',
        path: '/things/{id}',
        params: { id: '1' },
        payload: { name: 'thing' }
      }),
      expect.any(Function)
    )
  })

  it('keeps the status of an error the handler throws', async () => {
    const server = await serverWith(async () => {
      throw conflict('Already stored')
    })

    const response = await server.inject({
      method: 'POST',
      url: '/things/1',
      headers
    })

    expect(response.statusCode).toBe(409)
  })

  it('makes an error without a status a 500', async () => {
    const server = await serverWith(async () => {
      throw new Error('Database connection failed')
    })

    const response = await server.inject({
      method: 'POST',
      url: '/things/1',
      headers
    })

    expect(response.statusCode).toBe(500)
  })

  it('fails a method it has no success status for with a clear message', async () => {
    const server = Hapi.server()
    server.route({
      method: 'PATCH',
      path: '/things/{id}',
      handler: betaHandler(version, ({ respond }) => respond(null))
    })
    const onError = vi.fn()
    server.events.on({ name: 'request', channels: 'error' }, onError)
    await server.initialize()

    const response = await server.inject({
      method: 'PATCH',
      url: '/things/1',
      headers
    })

    expect(response.statusCode).toBe(500)
    expect(onError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        error: expect.objectContaining({
          message:
            'betaHandler has no success status for PATCH /things/{id}: add the method to SUCCESS'
        })
      }),
      expect.anything()
    )
  })

  it('rejects a request without an organisation ID before the handler runs', async () => {
    const handle = vi.fn()
    const server = await serverWith(handle)

    const response = await server.inject({
      method: 'POST',
      url: '/things/1',
      headers: { [CLIENT_ID_HEADER]: 'client-1' }
    })

    expect(response.statusCode).toBe(400)
    expect(handle).not.toHaveBeenCalled()
  })
})
