# DB schemas

What `beta-3` stores in MongoDB, specified the way the API is in [../../schemas](../../schemas/README.md):
one JSON Schema per entity, so a change to the stored shape is visible in review. Why it's shaped
this way is in [decisions](../../../../../docs/decisions.md).

```
common/envelope.schema.json        the fields every entity's document carries
request/request.schema.json        the stored shape of beta-3-g<N>-requests: each request, once
history/history.schema.json        the stored shape of beta-3-g<N>-history: every change to an entity
movement/movement.schema.json      the stored shape of beta-3-g<N>-movements
movement/movement.indexes.json     its indexes
movement/movement.examples.json    stored documents, as relaxed Extended JSON ($oid, $date, $binary)
collection/ delivery/ receipt/     likewise
undocumented-receipt/              likewise
openapi.json                       all of the above in one document, with no endpoints, to browse
```

## What a document holds

A request that stored something is kept once, in `requests`. The entities it created (movements,
collections, deliveries, receipts) refer to it by `requestId`, and hold only their envelope and
business fields. The two are written in one transaction (see
[recordRequest](../../../../common/data/record-request.js)), so neither is stored without the other.
A request that stored nothing, such as a `409`, aborts it and isn't kept.

- **A request**: `_id`, `requestId` (unique), `orgId`, `clientId`, `clientName`, `method`, `path`,
  `params`, `createdAt`, and `payload` with its `payloadHash`. It's never changed, so it has no
  `revision` or `updatedAt`, and no history.
  - `requestId` is the request's trace ID, returned as `x-request-id`, so it maps what's stored to the
    logs and to what the client sees. It's unique.
  - `orgId` is the organisation the request was for, and `clientId` the software provider that sent it
    (its Cognito token's `client_id`), both forwarded by the external API. An organisation can use more
    than one provider, or switch, so the two are recorded apart. `clientName` is the provider's name at
    the time, or null when the external API couldn't look it up.
  - `method` and `path` are the route it was sent to, as declared (e.g.
    `/beta-3/movements/{movementId}/collection`), and `params` the validated path parameters that
    filled it in (e.g. `{ movementId }`, empty for a route without any). A Collection's or documented
    Receipt's target is only in the URL, so without them the request wouldn't say what it was for.
  - It's kept apart from the entities because it may hold personal data, which can then be encrypted
    or given a retention period in one place, and because one request can create several entities,
    e.g. the Deliveries one `POST /deliveries` records.
- **An entity's envelope**: `_id`, `orgId`, `requestId`, `revision`, `createdAt`, `updatedAt`.
  - `_id` is a generated ObjectId, internal and never exposed. An entity's public ID (`movementId`,
    `deliveryId`, `undocumentedReceiptId`) is a field of its own.
  - `orgId` is the organisation the entity belongs to: the one whose request created it.
  - `requestId` is the `requestId` of the request that created the document: its trace ID. It never
    changes, so it links the documents one request created, e.g. the Deliveries one
    `POST /deliveries` recorded, and finds that request.
  - `revision` is the latest history entry's revision: 0 when the document is created, and one more
    for each change. Movements, Collections and Receipts are changed so far, by `PUT` and `DELETE` (a
    cancelled Collection or Receipt is removed, its last revision only on its history entry).
- **`payload`**: the request body as UTF-8 JSON bytes (`binData`). It's never queried or edited.
  The business fields can be worked out from it again, and a future read endpoint can build its
  response from it.
  - It's the same data as sent, not necessarily the same bytes. Hapi parses the body before the
    route sees it, and `payload` is `JSON.stringify` of that parsed body (see
    [toPayload](../../../../common/data/payload.js)). Every key and value is kept, in their order,
    but whitespace isn't, numbers are rewritten (`1.0` as `1`), and an integer beyond 2⁵³ would
    lose precision. The body also reaches this service through waste-movement-external-api, so
    the bytes received may not be the client's anyway.
  - Keeping the bytes exactly would mean capturing the raw body as it's read (Hapi's request `peek`
    event). Nothing needs that yet, and `payloadHash` doesn't depend on it.
- **`payloadHash`**: SHA-256, as hex, of the request's JSON with every object's keys sorted, so it's
  the same however a resubmission orders or spaces its keys. A second Collection or Receipt for the
  same key is the request resubmitted (`201`, nothing more stored) when its organisation and hash
  match those of the request that stored the first, and a `409` otherwise.
- **Business fields**: only what lookups and rules need. Each data module in [..](..) picks them
  explicitly from the request when it builds the document; nothing is copied wholesale.

| Collection            | Business fields                                            | Read by                                                                       |
| --------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------- |
| requests              | `requestId` (unique)                                       | a second Collection or Receipt, to tell a resubmission from a conflict        |
| requests              | `params.movementId`, `params.deliveryId`                   | `GET /info/movement-details/{id}`, to find cancelled Collections and Receipts |
| movements             | `movementId` (unique), `isHazardous`, `isCancelled`        | `POST /deliveries`, to group them; `POST /movements/{id}/collection`, exists  |
| collections           | `movementId` (unique)                                      | its unique index: a Movement has one Collection at a time, a second is a 409  |
| deliveries            | `deliveryId`, `movementIds[]`, `wasteType`                 | `POST /deliveries/{id}/receipt`, for its Movements                            |
| deliveries            | `movementIds[]`                                            | `GET /info/movement-details/{id}`, for a Movement's Deliveries                |
| deliveries            | `deliveryId`                                               | `GET /info/delivery-details/{id}`, for a Delivery and its Movements           |
| receipts              | `deliveryId` (unique)                                      | its unique index: a Delivery has one Receipt at a time, a second is a 409     |
| undocumented-receipts | `undocumentedReceiptId` (unique)                           | its routes, `/receipts/{undocumentedReceiptId}`                               |
| history               | `{ entityType, entityId, revision }` (unique), `requestId` | a document's history in order; everything one request changed                 |

A delivery's `wasteType` isn't read back yet, but it's worked out from the Movements rather than
sent, so it's the only record of how they were grouped. An undocumented Receipt has no Delivery and
no `wasteType`: its waste items, hazardous or not, are on its request.

## The requests collection

Why requests are stored apart from the entities they create, how to store one from a route, how to
look one up by the `x-request-id` a client quotes, and its limitations are in
[request/README.md](request/README.md).

## The history collection

Every document an entity's data module writes gets a history entry in the same transaction: what
happened (`created`, `updated` or `cancelled`), to which document (`entityType`, `entityId`, its `_id`), at which
`revision`, because of which request (`requestId`), and why (`reason`). An entry holds no entity
state and no actor, and is never changed. Every entry is a user's action: collecting, delivering or
receiving a Movement leaves the Movement, and its history, untouched. The rule, what each request writes, how to look
history up and its limitations are in [history/README.md](history/README.md).

## Format

- **MongoDB's `$jsonSchema` dialect**, as close to plain JSON Schema as it allows. It is each
  collection's validator in MongoDB (`strict`, `error`), which alone checks every write, so a
  badly shaped write is rejected from any client.
- **A JSON type goes in `type`** (`string`, `boolean`, `number`, `object`, `array`, or a list of
  them such as `["string", "null"]`), which JSON Schema and OpenAPI tools understand. **Only what `type` can't say goes in `bsonType`**:
  `objectId` (`_id`), `date` (`createdAt`, `updatedAt`), `binData` (`payload`) and `int`
  (`revision`), which tools show as untyped. MongoDB rejects a field with both, and doesn't
  support `type: "integer"`, `format`, `nullable` or `example`.
- **Shape only**: `type`, `bsonType`, `properties`, `required`, `additionalProperties`, `items`,
  `enum`, `title`, `description` and `$ref`. No conditional rules, formats or patterns: the API schemas
  check the request.
- **`$ref`s are resolved when a schema is loaded**, as MongoDB can't follow them. Each entity
  refers to the envelope's fields one by one; a request, which isn't an entity, only to its `_id`, and
  a history entry to none.
- **Closed objects**: nothing undocumented is stored, so every object has
  `"additionalProperties": false`, including the top level, which lists `_id`.
- **Every field has a `description`**, and **every entity has examples**, which MongoDB must
  accept.
- **Indexes** are a JSON array beside the schema, `{ "name", "key", "unique"? }`, named as MongoDB
  names them (`deliveryId_1`).

`schemas.test.js` checks all of the above, and stores every API request example through its data
module, checking it reads back unchanged from the `payload` of the request the entity refers to.

## Changing a schema

At boot, [syncDataSchemas](../../../../common/data/sync-data-schemas.js) creates each missing
collection with its schema as its validator and with its indexes. An existing collection must match
them exactly (titles and descriptions aside), or the service refuses to start.

| Change                                  | What to do             |
| --------------------------------------- | ---------------------- |
| A `title` or `description`              | Nothing                |
| Anything else in a schema, or any index | Bump `DATA_GENERATION` |

Bumping [../generation.js](../generation.js) starts the version on new, empty collections; the old
generation's are left behind. Rolling back across a bump resumes the older generation, as its
collections still match its schemas (see [decisions](../../../../../docs/decisions.md)).
