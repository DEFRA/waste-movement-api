# waste-movement-api

Backend API for the waste movement journey in Defra's Digital Waste Tracking (DWT) service, running on the
Core Delivery Platform (CDP). Built from the CDP Node.js backend template.

- [About this service](#about-this-service)
  - [Current state](#current-state)
  - [Where it fits](#where-it-fits)
- [API versions](#api-versions)
  - [Layout](#layout)
  - [Adding a version](#adding-a-version)
  - [Retiring a version](#retiring-a-version)
  - [Stored data and DATA_GENERATION](#stored-data-and-data_generation)
- [Requirements](#requirements)
  - [Node.js](#nodejs)
- [Local development](#local-development)
  - [Setup](#setup)
  - [Development](#development)
  - [Testing](#testing)
  - [Integration tests](#integration-tests)
  - [Environment variables](#environment-variables)
  - [Production](#production)
  - [Npm scripts](#npm-scripts)
  - [Update dependencies](#update-dependencies)
  - [Formatting](#formatting)
    - [Windows prettier issue](#windows-prettier-issue)
- [API endpoints](#api-endpoints)
- [Development helpers](#development-helpers)
  - [Proxy](#proxy)
- [Docker](#docker)
  - [Development image](#development-image)
  - [Production image](#production-image)
  - [Docker Compose](#docker-compose)
  - [Dependabot](#dependabot)
  - [SonarCloud](#sonarcloud)
- [Licence](#licence)
  - [About the licence](#about-the-licence)

## About this service

This is the Phase 2 API service, created under DWTC-337 to decouple the Phase 2 API from Phase 1 by
[splitting waste-movement-backend](https://refactored-train-pzzv3pk.pages.github.io/collections/phase2/backend-split/)
(DWT ADR 11).

It will serve the Phase 2 waste movement APIs, and in time the national waste movements API: the journey a
waste movement takes from creation to receipt. It covers:

- creating a movement
- recording its collection
- recording its delivery
- recording receipt of the waste, including waste received with no prior delivery

Earlier versions of this journey are served by
[waste-movement-backend](https://github.com/DEFRA/waste-movement-backend), alongside the Receipt of Waste API.

### Current state

The service serves the Phase 2 waste movement journey as **`beta-3`**, ported from
`waste-movement-backend`'s `beta-2` (at `b067981`) with the same contract: routes, JSON Schemas,
OpenAPI spec and storage. It has no Phase 1 (Receipt of Waste) endpoints and no `beta-1`.

The bundled OpenAPI spec is served at `GET /beta-3/openapi.json` (Basic auth, like every route but
`/health`): [src/versions/beta-3/schemas/openapi.json](src/versions/beta-3/schemas/openapi.json) with
every `$ref` resolved, bundled once at startup and served as written, so its `servers` are the public
URLs in every environment. A spec that can't be bundled stops the service from starting.

Not done yet:

- No Schemathesis or cross-repo UAT coverage for `beta-3`.

### Where it fits

It works the way `waste-movement-backend` serves the earlier versions:

- **Reached through the external API.**
  [waste-movement-external-api](https://github.com/DEFRA/waste-movement-external-api) proxies its
  `/beta-3/*` routes here unchanged (`WASTE_MOVEMENT_API_SERVICE_URL`, by default this service in the same
  CDP environment), once `beta-3` is in that service's `API_VERSIONS_ENABLED`.

- **Internal, not internet-facing.** Called by
  [waste-movement-external-api](https://github.com/DEFRA/waste-movement-external-api), which authenticates
  external callers and forwards the caller's organisation in the `x-dwt-organisation-id` header,
  and its software provider (the token's `client_id`, and its name) in `x-dwt-client-id` and
  `x-dwt-client-name`.
- **HTTP Basic auth** for callers, with credentials from `ACCESS_CRED_*` environment variables.
- **Owns its own MongoDB database**; no other service reads or writes it.
- **Calls [waste-tracking-id-backend](https://github.com/DEFRA/waste-tracking-id-backend)** for movement,
  delivery and undocumented receipt IDs.

The DWT architecture is modelled in
[digital-waste-tracking-docs](https://github.com/DEFRA/digital-waste-tracking-docs), which does not include
this service yet.

## API versions

### Layout

Everything specific to one version lives in its folder, so versions can't drift into each other.
What doesn't depend on the contract is shared.

```
src/
  common/              shared by every version
    validation/        createValidators(schemaRoot): JSON Schema request/response validators,
                       ajv errors mapped to the 400's errors[], withPayloadChecks, and the
                       generic date-time checks (emptyIsNotProvided, notInFuture)
    http/              waste-tracking-id-backend client: createMovementId, createDeliveryId,
                       createUndocumentedReceiptId
    data/              versionedCollections, loadDataSchemas, syncDataSchemas (collections
                       created from, and checked against, their DB schemas at boot),
                       documentStore (writes a document, mapping MongoDB rejecting it to a
                       DocumentValidationError), entityStore
                       (stamps the envelope, writes through documentStore with each
                       document's history entry, only in a transaction), newEntry
                       (history-entry.js: one entry per change: what, to which document,
                       at which revision, by which request), requestStore (a
                       request's body, its hash and who sent it), recordRequest
                       (a request and what it created, in one transaction), storedPayload
                       (payload and payloadHash), insertOnce (a resubmission of the
                       same request succeeds, a different one is a 409), withTransaction
                       (the driver re-runs it on a transient error), isDuplicateKeyError
    openapi/           bundle(specPath): an OpenAPI document with every $ref resolved;
                       openApiRoute(specPath): GET /openapi.json, serving it bundled
    client.js          getClient, from the x-dwt-client-id and x-dwt-client-name headers
    organisation.js    getOrganisationId, from the x-dwt-organisation-id header
    route-errors.js    handleBetaRouteError
  plugins/
    router.js          GET /health, and one register() per version
    journey-logger.js  logs each journey step against its Movement and Delivery IDs
  versions/beta-3/
    index.js           the version's plugin: its routes and DB schemas, synced at boot
    routes/            one file per endpoint, each a function of the version (index.js)
    schemas/           JSON Schemas, examples, openapi.json and the conventions they follow
    checks/            this version's payload checks: rules a schema can't express
    data/              DATA_GENERATION, request, movement, collection, delivery and receipt
                       data access, and the DB
                       schemas (data/schemas/) of what's stored
    tests/             its integration tests, over real HTTP (unit tests sit beside their code)
```

### Adding a version

1. Copy the latest version's folder: `cp -r src/versions/beta-3 src/versions/beta-4`.
2. In the copy, set `apiVersion` in `index.js`, rename the plugin export,
   and set `info.version` and `servers[].url` in `schemas/openapi.json`. The tests take the version
   name and collection names from `index.js`, so only comments still mention the old name.
3. Set `DATA_GENERATION` in `data/generation.js` back to `1`: the new version starts on its own
   collections.
4. Register it in [src/plugins/router.js](src/plugins/router.js):
   `await server.register(beta4, { routes: { prefix: '/beta-4' } })`.
5. Add its routes to [test/integration/expected-routes.js](test/integration/expected-routes.js) and
   [src/plugins/router.test.js](src/plugins/router.test.js).

Then change the new version freely; the old one is untouched.

### Retiring a version

Delete its folder and its line in `router.js`, and its routes from the route lists in tests. Its
collections (`<version>-g<N>-*`) are left in MongoDB; drop them by hand once nothing needs them.

### Stored data and DATA_GENERATION

Each version stores its data in its own collections, named `<version>-g<DATA_GENERATION>-<name>`,
e.g. `beta-3-g<N>-requests`, `-history`, `-movements`, `-collections`, `-deliveries` and
`-receipts`. What each
holds is specified in the version's `data/schemas/`, and enforced: each collection has its schema as
a MongoDB validator, which alone checks every write. Each accepted request is
stored once in `requests`: its body (`payload`), `payloadHash`, who sent it (`orgId`,
`clientId`, `clientName`), and where to (`method`, the route's `path`, and its `params`). The
entities it created keep an envelope (`orgId`, `requestId`, `revision`, `createdAt`, `updatedAt`)
and only the fields the business logic reads, e.g. a
movement's `isHazardous`, and find their request by `requestId`. A request and its entities are
written in one transaction (`recordRequest`), with a history entry for every document written, each
referring to the user's request by `requestId`. Why requests are stored apart, how to store one from a
route, and how to look one up by the `x-request-id` a client quotes are in the version's
[data/schemas/request/README.md](src/versions/beta-3/data/schemas/request/README.md); history, and
how to look it up, in [data/schemas/history/README.md](src/versions/beta-3/data/schemas/history/README.md).

**Bump `DATA_GENERATION`** (in the version's `data/generation.js`) for any change to a DB schema
other than to a `title` or `description`, even a new optional field, and any change to its indexes.
Until you do, the service refuses to start, saying which collection differs. There is no
migration: on its next boot the service starts on new, empty collections, and the old generation's
are left behind; drop them by hand once nothing needs them. Beta data is disposable, so this is the
reset.

Rolling back across a bump goes back to the older generation's data. In a shared environment, two
branches that bump to the same generation with different schemas clash: the second refuses to
start. Drop that generation's collections there by hand.

`movementId` and `deliveryId` are unique. A Movement is collected once, a hazardous Movement
delivered once and a Delivery received once: a collection's `movementId`, a delivery's `deliveryId`
(a hazardous Movement's is its Movement ID) and a receipt's `deliveryId` are unique, and a second
`POST /movements/{movementId}/collection`, `POST /movements/{movementId}/haz-delivery` or
`POST /deliveries/{deliveryId}/receipt` is a 409, from any organisation,
unless it's the same request resubmitted (same organisation and `payloadHash`, read from the stored
entity's request), which gets its 201 again and stores nothing, not even its own request. A transient
failure (a network drop, a primary election) re-runs the transaction, and a commit whose result is
unknown is retried, both by the MongoDB driver; nothing else is retried. A duplicate key when creating
a movement, recording a non-hazardous delivery or recording an undocumented receipt is a 500: a minted ID taken
twice, or the external API sending a stored request again with its trace ID (`requestId`).

A Movement is changed by `PUT` (an update, sending the whole body) or `DELETE` (a cancellation, which
keeps it and marks it `isCancelled`), each giving its reason in an `x-reason` header: an RFC 9651
Display String, stored decoded on the change's history entry. A change is a new `revision`, locked on
the one read: of two at once, the second is a 409 and stores nothing. The latest body is on the
request of the history entry for the current revision. Another organisation's Movement is a 404, as
for an unknown ID, and a cancelled one is a 410.

A Collection is changed the same way at `/movements/{movementId}/collection`, except that a `DELETE`
removes it, keeping its request and history, so a new one can be recorded with `POST`. Until then its
`GET`, `PUT` and `DELETE` are a 404, as if none had been recorded. Another organisation's Collection
is a 404, as for an unknown ID; a Movement of the caller's with no Collection is a 404 saying none has
been recorded.

A Receipt against a Delivery is changed the same way, at `/deliveries/{deliveryId}/receipt`: a
`DELETE` removes it, keeping its request and history, after which it's a 404 saying none has been
recorded. Another organisation's is a 404, as for an unknown Delivery ID.

An undocumented Receipt (`POST /receipts`) has no Delivery: it gets an ID of its own,
`undocumentedReceiptId`, is stored apart, in `undocumented-receipts`, and is changed at
`/receipts/{undocumentedReceiptId}`. One never recorded, cancelled, or another organisation's is the
same 404.

A request records one Delivery: `POST /deliveries` of one or more non-hazardous Movements, under a
minted ID, or `POST /movements/{movementId}/haz-delivery` of one hazardous Movement, under its
Movement ID. Any organisation can deliver a Movement. A Delivery is read at
`/deliveries/{deliveryId}`: the body it was recorded with, plus its `deliveryId`, `movementIds` and
`wasteType`. A non-hazardous Delivery is cancelled by `DELETE`, which keeps it and marks it
`isCancelled`, after which its `GET` and `DELETE` are a 410 and Movement details leaves it out; its
Receipt is untouched, and one can still be recorded against it. A hazardous Delivery can't be cancelled: a 409. Another organisation's
Delivery is a 404, as for an unknown ID.

## Requirements

### Node.js

Please install [Node.js](http://nodejs.org/) `>= v24` and [npm](https://nodejs.org/) `>= v11`. You will find it
easier to use the Node Version Manager [nvm](https://github.com/creationix/nvm)

To use the correct version of Node.js for this application, via nvm:

```bash
cd waste-movement-api
nvm use
```

## Local development

### Setup

Install application dependencies:

```bash
npm install
```

### Git hooks

Install git hooks (optional). The pre-commit hook runs the security audit, format check, lint and tests.

```bash
npm run setup:husky
```

### Development

To run the application in `development` mode run:

```bash
npm run dev
```

### Testing

To run the unit and route tests, with coverage, run:

```bash
npm run test
```

They share one in-memory MongoDB replica set for the whole run (`.vite/mongo-memory-server.js`).

Route tests take a `server` from [test/helpers/route-fixtures.js](test/helpers/route-fixtures.js), a
[Vitest fixture](https://vitest.dev/guide/test-context.html) with one initialised server per file,
and extend it with their own, e.g. a `submit` for their route. Mocks are cleared and spies restored
before every test (`clearMocks` and `restoreMocks` in `vitest.config.js`), so a test never inherits
another's stub.

### Integration tests

To run the service over real HTTP, against an in-memory MongoDB and a stub waste-tracking-id-backend:

```bash
npm run test:integration
```

See [test/integration/README.md](test/integration/README.md). CI runs both.

### Environment variables

See [.env.example](.env.example) and [src/config.js](src/config.js). The ones specific to this service:

| Variable                                   | Purpose                                                                                                          |
| :----------------------------------------- | :--------------------------------------------------------------------------------------------------------------- |
| `ACCESS_CRED_*`                            | One per caller: base64 of `<username>=<password>`, checked by HTTP Basic auth                                    |
| `WASTE_TRACKING_URL`                       | waste-tracking-id-backend's base URL. Defaults to the one in the same CDP environment                            |
| `SERVICE_AUTH_PASSWORD_WASTE_MOVEMENT_API` | The password sent to waste-tracking-id-backend as `waste-movement-api` (`SERVICE_AUTH_USERNAME_…` sets the user) |
| `PROBLEM_DETAILS_TYPE_BASE`                | Base URI of the RFC 9457 problem `type`s in error responses                                                      |

### Production

To mimic the application running in `production` mode locally run:

```bash
npm start
```

### Npm scripts

All available Npm scripts can be seen in [package.json](./package.json).
To view them in your command line run:

```bash
npm run
```

### Update dependencies

To update dependencies use [npm-check-updates](https://github.com/raineorshine/npm-check-updates):

> The following script is a good start. Check out all the options on
> the [npm-check-updates](https://github.com/raineorshine/npm-check-updates)

```bash
ncu --interactive --format group
```

### Formatting

#### Windows prettier issue

If you are having issues with formatting of line breaks on Windows update your global git config by running:

```bash
git config --global core.autocrlf false
```

## API endpoints

Every route but `/health` needs HTTP Basic auth, and every error is an RFC 9457 problem response
(`application/problem+json`). The beta routes also need the caller's organisation in the
`x-dwt-organisation-id` header and its software provider in `x-dwt-client-id` (and, when known, its
name in `x-dwt-client-name`), which waste-movement-external-api sets. A missing organisation is a 400
(an invalid API code); a missing client ID is a 500, as the external API always sends one.

| Endpoint                                            | Description                                        |
| :-------------------------------------------------- | :------------------------------------------------- |
| `GET: /health`                                      | Health (no auth)                                   |
| `POST: /beta-3/movements`                           | Create a Movement                                  |
| `GET: /beta-3/movements/{movementId}`               | Get a Movement                                     |
| `PUT: /beta-3/movements/{movementId}`               | Update a Movement (needs `x-reason`)               |
| `DELETE: /beta-3/movements/{movementId}`            | Cancel a Movement (needs `x-reason`)               |
| `POST: /beta-3/movements/{movementId}/collection`   | Record the Collection for a Movement               |
| `GET: /beta-3/movements/{movementId}/collection`    | Get the Collection for a Movement                  |
| `PUT: /beta-3/movements/{movementId}/collection`    | Correct a Collection (needs `x-reason`)            |
| `DELETE: /beta-3/movements/{movementId}/collection` | Cancel a Collection (needs `x-reason`)             |
| `POST: /beta-3/movements/{movementId}/haz-delivery` | Record the Delivery of a hazardous Movement        |
| `POST: /beta-3/deliveries`                          | Record a Delivery of non-hazardous Movements       |
| `GET: /beta-3/deliveries/{deliveryId}`              | Get a Delivery                                     |
| `DELETE: /beta-3/deliveries/{deliveryId}`           | Cancel a non-hazardous Delivery (needs `x-reason`) |
| `POST: /beta-3/deliveries/{deliveryId}/receipt`     | Record receipt of waste against a Delivery         |
| `GET: /beta-3/deliveries/{deliveryId}/receipt`      | Get the Receipt for a Delivery                     |
| `PUT: /beta-3/deliveries/{deliveryId}/receipt`      | Correct a Receipt (needs `x-reason`)               |
| `DELETE: /beta-3/deliveries/{deliveryId}/receipt`   | Cancel a Receipt (needs `x-reason`)                |
| `POST: /beta-3/receipts`                            | Record receipt of undocumented waste               |
| `GET: /beta-3/receipts/{undocumentedReceiptId}`     | Get an undocumented Receipt                        |
| `PUT: /beta-3/receipts/{undocumentedReceiptId}`     | Correct an undocumented Receipt (needs `x-reason`) |
| `DELETE: /beta-3/receipts/{undocumentedReceiptId}`  | Cancel an undocumented Receipt (needs `x-reason`)  |

The request and response bodies are defined in [src/versions/beta-3/schemas](src/versions/beta-3/schemas),
described by its [openapi.json](src/versions/beta-3/schemas/openapi.json).

## Development helpers

### Proxy

We are using forward-proxy which is set up by default. Services are automatically configured with the proxy environment variables when deployed.

Node.js 24 uses these variables to route outbound HTTP(S) requests through the proxy:

NODE_USE_ENV_PROXY=1
HTTPS_PROXY=...
NO_PROXY=...

No additional proxy configuration is required in the service.

## Docker

Build:

```bash
docker build --no-cache --tag waste-movement-api .
```

Run:

```bash
docker run -e PORT=3001 -p 3001:3001 waste-movement-api
```

### Docker Compose

A local environment with:

- MongoDB (required for this service), as a replica set: every write is a transaction, which a
  standalone `mongod` can't run
- waste-tracking-id-backend (mints movement, delivery and undocumented receipt IDs)
- This service, on port 3007

```bash
docker compose up --build -d
```

The stack is defined once in digital-waste-tracking-uat ([shared-compose/](https://github.com/DEFRA/digital-waste-tracking-uat/tree/main/shared-compose)) and shared with the other service repos. `compose.yml` includes it and `compose.override-shared.yml` builds this service from your checkout. Its credentials are made-up local-only values, so no `.env` is needed; see `.env.example` for the optional overrides.

### Dependabot

Dependabot is configured in [.github/dependabot.yml](.github/dependabot.yml). It proposes npm and GitHub
Actions updates weekly, and only npm versions at least 7 days old, matching `min-release-age` in
[.npmrc](.npmrc).

### SonarCloud

Instructions for setting up SonarCloud can be found in [sonar-project.properties](./sonar-project.properties)

## Licence

THIS INFORMATION IS LICENSED UNDER THE CONDITIONS OF THE OPEN GOVERNMENT LICENCE found at:

<http://www.nationalarchives.gov.uk/doc/open-government-licence/version/3>

The following attribution statement MUST be cited in your products and applications when using this information.

> Contains public sector information licensed under the Open Government license v3

### About the licence

The Open Government Licence (OGL) was developed by the Controller of Her Majesty's Stationery Office (HMSO) to enable
information providers in the public sector to license the use and re-use of their information under a common open
licence.

It is designed to encourage use and re-use of information freely and flexibly, with only a few conditions.
