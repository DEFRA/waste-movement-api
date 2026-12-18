# Serve the beta-3 OpenAPI spec from waste-movement-api

DWTC-362 · tech proposal (pitch)

## Problem

The beta-3 contract is `src/versions/beta-3/schemas/openapi.json`. It `$ref`s the JSON Schemas
and named examples beside it, so on its own it isn't a usable document. `src/common/openapi/bundle.js`
already resolves it into one self-contained document, but only `openapi.test.js` calls it. No
service serves a spec, so the only copies are the docs sites' own bundles, and nothing shows that
they match what is built.

The spec grows endpoint by endpoint from beta-3, and it is the contract. The service should serve
exactly the spec it was built with.

## Appetite

Small: a day or so. One shared route factory, one line in the beta-3 version, tests and README.
waste-movement-api only.

## Solution

### `GET /beta-3/openapi.json`

New `src/common/openapi/openapi-route.js`, beside `bundle.js`:

```js
import { bundle } from './bundle.js'

/**
 * The route serving an OpenAPI document, bundled when this is called, not
 * per request: a spec that can't be bundled throws here.
 * @param {string} specPath - absolute path of the OpenAPI document
 */
export const openApiRoute = (specPath) => {
  const spec = JSON.stringify(bundle(specPath))
  return () => ({
    method: 'GET',
    path: '/openapi.json',
    options: { description: 'The OpenAPI spec of this version' },
    handler: (_request, h) => h.response(spec).type('application/json')
  })
}
```

- **It returns `() => route`.** That fits the version's `routes.map((route) => route(version))`
  list, so route registration is unchanged. It ignores `version`.
- **It serialises once.** Every response sends the same string, and nothing can change the
  shared object.
- **Its handler is plain, not `betaHandler`.** `betaHandler` requires `x-dwt-organisation-id` and
  a client ID, and wraps results in `{ data }`. The spec belongs to no organisation and is returned
  raw.
- **It keeps the default Basic auth.** It is internal, like every route except `/health`.

In `src/versions/beta-3/index.js`:

```js
const getOpenApi = openApiRoute(
  path.join(import.meta.dirname, 'schemas', 'openapi.json')
)

const routes = [
  // …existing routes
  getOpenApi
]
```

The router's `/beta-3` prefix gives `/beta-3/openapi.json`.

### Fail at startup, not at request time

`openApiRoute` runs at module load, as `dataSchemas = loadDataSchemas(...)` does. A missing file
or pointer, or a circular `$ref`, makes `bundle` throw while `router.js` imports beta-3, and the
server doesn't start. The error says which ref failed, e.g. `Cannot resolve $ref "…" in …`.

Startup checks only that the spec bundles. Structural validity against the OpenAPI 3.1 schema
stays in `openapi.test.js`, which fails the build. `validateOpenApi` and `openapi-3.1.json` stay in
`test/helpers/`: there are no new production dependencies and no validation on boot.

### Served as written

`openapi.json` is unchanged. `info.version` is `beta-3`, and `servers` lists only the public URL
(`https://waste-tracking.integration.api.defra.gov.uk/beta-3`). Nothing is rewritten per
environment, so every environment serves the same bytes. The new route is not added to the spec's
`paths`: the spec doesn't describe its own endpoint, and its global `bearerAuth` + `apiCode`
security wouldn't apply to it.

### Tests

`src/common/openapi/openapi-route.test.js` covers the factory against the existing `test-fixtures/`:

- The route is `GET /openapi.json`, and its handler sends the bundled fixture as
  `application/json`.
- `openApiRoute(fixture('missing-file.json'))` and `openApiRoute(fixture('circular.json'))` throw
  when called.

`src/versions/beta-3/routes/get-openapi.test.js` calls the real route with `server.inject` and
Basic auth (`test/helpers/route-fixtures.js`):

- It returns 200 with `content-type: application/json`.
- The body contains no `$ref`.
- `validateOpenApi(body)` is `null`, the same check as `openapi.test.js`.
- The body equals `bundle(specPath)`: it is served as written.
- `info.version` is `beta-3`, and every `servers[].url` starts with `https://` and contains no
  `cdp-int` or `.cdp-`.

In `src/plugins/router.test.js`, add `/beta-3/openapi.json` to both the route table list and the
"requires Basic auth on every route but /health" map, as `401`.

### README

- **Current state:** remove the "bundled OpenAPI spec isn't served" bullet from "Not done yet".
  Say that the spec is served at `GET /beta-3/openapi.json` (Basic auth), bundled once at startup
  from `schemas/openapi.json`, and that a spec that can't be bundled stops the service from
  starting.
- **Layout tree:** extend the `openapi/` line, adding `openApiRoute(specPath)`, the route
  serving it.
- **Adding a version:** no new step. Copying the folder copies `index.js` with its
  `openApiRoute(...)` call, which resolves against the new folder.

## Rabbit holes

- **Validating at boot.** It would move ajv, ajv-formats and the OpenAPI meta-schema into
  production for a check CI already makes. Don't.
- **Rewriting `servers` per environment.** The served spec is the contract. Rewriting it makes
  environments differ and could leak internal CDP URLs.
- **Caching headers or ETags.** The spec changes only on deploy. Leave them out until a consumer
  asks.
- **Folding the route into `betaHandler`.** Its org, client and request-recording context doesn't
  apply. Keep the handler plain.

## No-gos

- **The external API route.** The proxy only POSTs today, `usesApiCodeHeader` requires
  `x-api-code` on every `/beta-3/*` path, and whether the route is public or needs the bearer
  token is undecided. A follow-up ticket covers these and the beta-3 UAT check.
- **Specs for beta-1 or beta-2.**
- **YAML.** JSON only. Add `openapi.yaml` if a consumer needs it.
- **Rendering** (Swagger UI or Redoc).
- **Syncing to the docs sites** (DWTC-353). Tell that ticket the endpoint exists.
