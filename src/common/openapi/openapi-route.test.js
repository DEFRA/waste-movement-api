import path from 'node:path'
import { bundle } from './bundle.js'
import { openApiRoute } from './openapi-route.js'

const fixture = (name) => path.join(import.meta.dirname, 'test-fixtures', name)

describe('openApiRoute', () => {
  test('is GET /openapi.json', () => {
    const route = openApiRoute(fixture('openapi.json'))()

    expect(route).toMatchObject({ method: 'GET', path: '/openapi.json' })
  })

  test('sends the bundled document as application/json', () => {
    const route = openApiRoute(fixture('openapi.json'))()
    const response = { type: vi.fn().mockReturnThis() }
    const h = { response: vi.fn().mockReturnValue(response) }

    expect(route.handler({}, h)).toBe(response)
    expect(JSON.parse(h.response.mock.calls[0][0])).toEqual(
      bundle(fixture('openapi.json'))
    )
    expect(response.type).toHaveBeenCalledWith('application/json')
  })

  test.each(['missing-file.json', 'missing-pointer.json', 'circular.json'])(
    'throws when called, for a spec that cannot be bundled (%s)',
    (name) => {
      expect(() => openApiRoute(fixture(name))).toThrow()
    }
  )
})
