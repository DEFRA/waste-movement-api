# Design decisions

Why the service is shaped the way it is. The [README](../README.md#api-versions) describes the
layout and how to work with it; this records the choices behind it.

## One folder per API version

Everything specific to a version (routes, JSON Schemas, OpenAPI spec, payload checks, data access,
its tests) lives in `src/versions/<version>/`. Adding a version is copying the folder; retiring one is
deleting it.

**Why:** in `waste-movement-backend`, versions share files keyed by a version string, so changing one
version risks changing another, and retiring one means finding its pieces across the tree. Duplicating
a folder is cheap, and lets a new version change freely while the old one stays untouched.

## Shared code is only what doesn't depend on the contract

`src/common/` holds generic machinery: the validator (parameterised by schema root, not by version
name), ajv error mapping, the waste-tracking-id-backend client, collection naming, the DB schema
sync, route error handling, the organisation header and the OpenAPI `$ref` resolver. Anything that
encodes the contract stays in the version folder, even if it's currently identical across versions.

**Why:** shared contract code is how versions drift into each other. Generic code changing for every
version at once is what we want.

## Data generations, reset by hand

Each version stores data in its own collections, `<version>-g<DATA_GENERATION>-<name>`. Any change
to a DB schema (other than a title or description) or its indexes is a new generation: a developer
bumps `DATA_GENERATION`, and the service starts on new, empty collections. The old generation's are
left behind, not dropped. There is no migration. (Renamed from "data revision", so it can't be
confused with a per-document revision.)

**Why:** beta data is disposable, so a reset is enough, and a manual bump is simple and explicit.

**Risk accepted:** a rollback across a bump resumes the older generation, which is still there, so
each generation holds its own stretches of the timeline, and what was stored on the newer one can't
be found until it's deployed again. A rollback within a generation, as most are, isn't affected.

## DB schemas enforced by MongoDB, checked at boot

Each version's `data/schemas/` specifies what's stored. At boot, a missing collection is created with
its schema as its validator and with its indexes; an existing one must match them exactly, or the
service refuses to start until `DATA_GENERATION` is bumped. Validators and indexes are never changed
on an existing collection.

**Why:** the stored shape is reviewed like the API's, and MongoDB rejects a write that doesn't match,
from any client. Checking only collection metadata keeps boot fast however much is stored, and
needs only the `readWrite` role; never changing an existing collection means there's no deciding
which changes are safe.

## MongoDB alone validates writes

Writes aren't checked against the DB schema in the code first: MongoDB's validator is the only
check. `documentStore` turns MongoDB rejecting a document (code 121) into a
`DocumentValidationError`, a 500, keeping which rules it broke and where, and dropping the values
MongoDB quotes back (`consideredValue`), which can be personal data. An `insertMany` stops at the
first rejected document, so it's all or nothing only in a transaction, as every route's writes are.

**Why:** one validator, not two that could disagree. Checking in the code as well (with ajv) needed
its own reading of `bsonType`, and caught nothing MongoDB doesn't.

**Risk accepted:** a rejected write costs a round trip to MongoDB, and a test writing to a collection
without its validator isn't checked: data tests create theirs with `syncDataSchemas`.

## A request is stored once; the entities it created refer to it

Every request that stored something is kept once, in its version's `requests` collection: the
request body (`payload`, UTF-8 JSON bytes), its `payloadHash`, and who sent it (`orgId`, `clientId`,
`clientName`). The entities it created (Movements, Collections, Deliveries, Receipts) hold an
envelope (`orgId`, `requestId`, `revision`, timestamps) and only the business fields a lookup or
rule reads: a Movement keeps `isHazardous`, not its waste items. They find their request by
`requestId`. Each data module picks those fields explicitly when it builds the document; there are
no separate API ↔ DB mappers, as every response today holds only IDs and routes build them inline.
Add a mapper when a read endpoint needs a response built from `payload`.

A request and what it created are written in one transaction (`recordRequest`), so neither is ever
stored without the other. A request that stored nothing, such as a 409 or a resubmission answered
from what's already stored, aborts that transaction and isn't kept: `requests` holds only requests
something refers to. Rejected requests are in the logs, not the database.

`payload` is the parsed body serialised again, so it's the same data as sent but not necessarily the
same bytes (see the schema README).

**Why:**

- **Personal data in one place.** A request body may hold personal data. Kept apart from the
  entities, it can later be encrypted, given a retention period or restricted in access without
  touching them.
- **No copies.** One request can create several entities: a `POST /deliveries` records one
  Delivery per hazardous Movement plus one for the rest, and a `POST /receipts` an empty Delivery
  and its Receipt. Each used to keep a whole copy of the body.
- **History.** Once documents can be updated, a history entry will refer to the request behind each
  change in the same way.
- The stored request is always the data the client sent. The business fields stay small and can
  change freely, since they can be worked out from the payload again, through `requestId`.

**Risk accepted:** `requestId` is the trace ID, unique in `requests`. When the external API sends a
request again with the same trace ID, after its timeout fired or the response was lost though the
first was stored, the second is a duplicate key: a `500` for `POST /movements`, `POST /deliveries` and
`POST /receipts`, and nothing more is stored. (A Collection or Receipt sent again is answered `201` by
its own unique key.) This only happens inside CDP, between the two services, so it's left unhandled.

## `_id` is internal; `requestId` links what one request created

Every document's `_id` is a generated ObjectId that's never exposed. Public IDs (`movementId`,
`deliveryId`) are fields of their own, with their own indexes. A document has the `requestId` of the
request that created it, which never changes: the request's trace ID, which the API returns as
`x-request-id`. It's unique in `requests`.

**Why:** the public IDs aren't always unique (a resubmitted hazardous Movement's Delivery ID repeats),
and keeping them out of `_id` leaves room to change that. A `requestId` that never changes is what
ties together the several Deliveries one `POST /deliveries` records. Being the trace ID, it maps what's
stored to the logs and to the `x-request-id` a client quotes. Later writers will be recorded by a history collection, once documents can be updated.

## A request records the software provider as well as the organisation

Beside `orgId`, every stored request has the `clientId` of the software provider that sent it (its
Cognito token's `client_id`, forwarded by the external API) and its `clientName` at the time, or null
when the external API couldn't look it up. They're on the request, not the entities: they say who
sent a request, and once entities can be updated, each change can come from a different provider. A missing client ID is a 500, not a 400: the external API
rejects a token without one, so it's a fault between the two services, not the caller's.

**Why:** an organisation can use more than one software provider, or switch, and what's sent can differ
between them, so knowing which sent a request helps to debug it. The ID is what to query by; the name
can change, so it's a snapshot, kept only to read. Neither takes part in telling a resubmission from a
conflict: the same organisation's same request through another provider is still the same request.

## A Movement is collected once and a Delivery received once; a different second one is a 409

A Collection's `movementId` and a Receipt's `deliveryId` each have a unique index. When a
`POST /movements/{movementId}/collection` or `POST /deliveries/{deliveryId}/receipt` finds the key taken,
the `orgId` and `payloadHash` of the request that stored the document decide (see `insertOnce`): the same organisation's same
request is answered `201` again and nothing more is stored; anything else is `409 Conflict`, and the
first is kept. The index also stops two concurrent requests both storing one.

`payloadHash` is SHA-256 of the request's JSON with every object's keys sorted, so a retry that orders
or spaces its keys differently is still the same request. An array's order is meaning, so it counts.

**Why:** a client retrying a request whose response it lost must not be told it conflicts with itself,
while a different second Collection or Receipt is a conflict with the stored state, not a malformed
request, and `409` says so. A stored document whose request is missing can't happen, as the two
are written together, so it's a 500. This departs from the
[API standards](../../digital-waste-tracking-api-docs/docs/api/standards.md) §1, which hold off on
`409` and keep `400` for every client error.

**Risk accepted:** an undocumented receipt (`POST /receipts`) mints a new Delivery ID every time, so it
has no key of its own to find a resubmission by. One sent again as a new request records a second one,
as do `POST /movements` and `POST /deliveries`.
