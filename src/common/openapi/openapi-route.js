// The route serving a version's OpenAPI document, self-contained (see
// bundle.js). It's bundled once, when openApiRoute is called at module load,
// so a spec that can't be bundled stops the service from starting rather
// than being served broken. Every response then sends the same string.
import { bundle } from './bundle.js'

/**
 * @param {string} specPath - absolute path of the OpenAPI document
 * @returns {() => object} the route, as a function like a version's other
 * routes (it needs nothing from the version)
 */
export const openApiRoute = (specPath) => {
  const spec = JSON.stringify(bundle(specPath))

  return () => ({
    method: 'GET',
    path: '/openapi.json',
    options: {
      description: 'Get the OpenAPI spec of this version',
      notes:
        'Returns the OpenAPI document this version was built with, with every $ref resolved, as written: its servers are the public URLs.'
    },
    handler: (_request, h) => h.response(spec).type('application/json')
  })
}
