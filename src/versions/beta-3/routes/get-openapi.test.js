import path from 'node:path'
import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import { validateOpenApi } from '#test/helpers/openapi/validate-openapi.js'
import { bundle } from '#/common/openapi/bundle.js'
import { version } from '../index.js'

const { apiVersion } = version
const specPath = path.join(import.meta.dirname, '..', 'schemas', 'openapi.json')

const test = routeTest.extend({
  // The spec, as an authenticated caller gets it
  getSpec: async ({ server }, use) => {
    await use(() =>
      server.inject({
        method: 'GET',
        url: `/${apiVersion}/openapi.json`,
        headers: { Authorization: `Basic ${requestBasicAuthTest1}` }
      })
    )
  }
})

describe(`get OpenAPI spec Route Tests version: ${apiVersion}`, () => {
  test('returns 200 as application/json', async ({ getSpec }) => {
    const { statusCode, headers } = await getSpec()

    expect(statusCode).toBe(HTTP_STATUS.OK)
    expect(headers['content-type']).toMatch(/^application\/json/)
  })

  test('returns a self-contained, valid OpenAPI 3.1 document', async ({
    getSpec
  }) => {
    const { payload } = await getSpec()
    const spec = JSON.parse(payload)

    expect(payload).not.toContain('$ref')
    expect(spec.openapi).toMatch(/^3\.1\./)
    expect(validateOpenApi(spec)).toBeNull()
  })

  test('serves the spec as written', async ({ getSpec }) => {
    const spec = JSON.parse((await getSpec()).payload)

    expect(spec).toEqual(bundle(specPath))
    expect(spec.info.version).toBe(apiVersion)
  })

  test('lists only public servers, never an internal CDP URL', async ({
    getSpec
  }) => {
    const { servers } = JSON.parse((await getSpec()).payload)

    expect(servers.length).toBeGreaterThan(0)
    for (const { url } of servers) {
      expect(url).toMatch(/^https:\/\//)
      expect(url).not.toMatch(/cdp-int|\.cdp-/)
    }
  })
})
