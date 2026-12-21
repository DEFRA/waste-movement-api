// Writes each API version's OpenAPI spec, exactly as the service serves it at
// GET /<version>/openapi.json, to <outDir>/<version>/openapi.json. CI
// publishes the result as a PR artifact (.github/workflows/spec-changes.yml).
//
// It bundles nothing itself: it calls each version's getOpenApi route's
// handler, so the bytes come from the code that serves them. Importing a
// version needs no env vars and no MongoDB.
//
//   node scripts/publish-specs.js <outDir>
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { getOpenApi as beta3 } from '#/versions/beta-3/index.js'

// One line per API version, as in src/plugins/router.js
const specRoutes = { 'beta-3': beta3 }

// The body a route's handler responds with: the toolkit hands it back
const servedBody = (route) =>
  route.handler({}, { response: (body) => ({ type: () => body }) })

const writeSpec = (outDir, [version, getOpenApi]) => {
  const file = path.join(outDir, version, 'openapi.json')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, servedBody(getOpenApi()))
  return file
}

/**
 * @param {string} outDir - where to write, created if missing
 * @returns {string[]} the files written
 */
export const publishSpecs = (outDir) =>
  Object.entries(specRoutes)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map((entry) => writeSpec(outDir, entry))

if (import.meta.filename === process.argv[1]) {
  const [outDir] = process.argv.slice(2)
  if (!outDir) {
    console.error('Usage: node scripts/publish-specs.js <outDir>')
    process.exit(1)
  }
  publishSpecs(path.resolve(outDir)).forEach((file) => {
    console.log(`Wrote ${file}`)
  })
}
