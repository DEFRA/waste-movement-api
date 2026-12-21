import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { test as base } from '#test/helpers/route-fixtures.js'
import { publishSpecs } from './publish-specs.js'

const test = base.extend({
  // A fresh, empty folder to write to, removed afterwards
  // eslint-disable-next-line no-empty-pattern
  outDir: async ({}, use) => {
    const outDir = mkdtempSync(path.join(tmpdir(), 'publish-specs-'))
    await use(outDir)
    rmSync(outDir, { recursive: true, force: true })
  }
})

describe('publishSpecs', () => {
  test('writes each version the bytes its /openapi.json serves', async ({
    server,
    outDir
  }) => {
    const written = publishSpecs(outDir)

    expect(written).toEqual([path.join(outDir, 'beta-3', 'openapi.json')])
    const [file] = written
    const { payload } = await server.inject({
      method: 'GET',
      url: '/beta-3/openapi.json',
      headers: { Authorization: `Basic ${requestBasicAuthTest1}` }
    })
    expect(readFileSync(file, 'utf-8')).toBe(payload)
  })
})
