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

## One handler wrapper for every beta route

The one exception to the rule above: every beta route's handler is wrapped in `betaHandler`
(`src/common/beta-handler.js`). It works out the request ID, organisation and client, gives the
handler `record(work)` to store the request with what it writes, and `respond(data)`, which sets
`x-request-id` and picks the status and body from the method: POST 201 and PUT 200 with
`{ data, validation: { warnings } }`, GET 200 with `{ data, meta }` (the handler passes `meta`), and
DELETE 204 with no body. Whatever the handler throws is mapped by `handleBetaRouteError`. The
handler keeps only what's particular to its route.

**Why:** every route repeated the same ~25 lines of this, and each version adds a create, get,
update and delete per entity. The envelope and success statuses are contract, but they're the same
for every beta version so far; if a version changes them, `betaHandler` takes that version's
response shape as a parameter then, rather than every route copying it now.

## Data generations, reset by hand

Each version stores data in its own collections, `<version>-g<DATA_GENERATION>-<name>`. Any change
to a DB schema (other than a title or description) or its indexes is a new generation: a developer
bumps `DATA_GENERATION`, and the service starts on new, empty collections. The old generation's are
left behind, not dropped. There is no migration. (Renamed from "data revision", so it can't be
confused with a per-document revision.)

**Why:** beta data is disposable, so a reset is enough, and a manual bump is simple and explicit.

**Risk accepted:** a rollback across a bump resumes the older generation, which is still there, so
each generation holds its own stretches of the timeline, and what was stored on the newer one can't
be found until it's deployed again. A rollback within a generation, as most are, isn't affected. A
rolling deployment across a bump runs both generations at once for a while: a write accepted by an
old instance is in the old generation's collections, and a follow-up served by a new one won't find
it (a `404`). Beta data is disposable, so that's accepted; a release that needs a clean cut pauses
writes for the rollout.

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
request body (`payload`, UTF-8 JSON bytes), its `payloadHash`, who sent it (`orgId`, `clientId`,
`clientName`), and where to: `method`, the route's `path` as declared, and the `params` that filled
it in. A Collection's `movementId` and a documented Receipt's `deliveryId` are only in the URL, so
without `params` the request wouldn't say what it was for. The entities it created (Movements,
Collections, Deliveries, Receipts) hold an envelope (`orgId`, `requestId`, `revision`, timestamps)
and only the business fields a lookup or rule reads: a Movement keeps `isHazardous`, not its waste
items. They find their request by `requestId`. Each data module picks those fields explicitly when it
builds the document; there are no separate API ↔ DB mappers, as every response today holds only IDs
and routes build them inline. Add a mapper when a read endpoint needs a response built from
`payload`.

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
- **No copies.** An entity never keeps a copy of the body it was created from. (When one
  `POST /deliveries` recorded several Deliveries, each used to keep a whole copy.)
- **History.** Each history entry refers to the request behind its change in the same way (see
  "Every history entry is a user's action").
- The stored request is always the data the client sent. The business fields stay small and can
  change freely, since they can be worked out from the payload again, through `requestId`.

**Risk accepted:** `requestId` is the trace ID, unique in `requests`. When the external API sends a
request again with the same trace ID, after its timeout fired or the response was lost though the
first was stored, the second is a duplicate key: a `500` for `POST /movements`, `POST /deliveries` and
`POST /receipts`, and nothing more is stored. (A Collection, hazardous Delivery or Receipt sent again is
answered `201` by its own unique key.) This only happens inside CDP, between the two services, so it's left
unhandled.

## `_id` is internal; `requestId` links what one request created

Every document's `_id` is a generated ObjectId that's never exposed. Public IDs (`movementId`,
`deliveryId`, `undocumentedReceiptId`) are fields of their own, with their own indexes. A document has the `requestId` of the
request that created it, which never changes: the request's trace ID, which the API returns as
`x-request-id`. It's unique in `requests`.

**Why:** a public ID can be shared between entities (a hazardous Delivery's `deliveryId` is its
Movement's `movementId`), and keeping them out of `_id` leaves room to change their format. A
`requestId` that never changes ties a document to the request that created it. Being the trace ID, it maps what's
stored to the logs and to the `x-request-id` a client quotes. The request behind a later change will
be its history entry's `requestId`; a document's own `requestId` stays that of the request that
created it.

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

## A Movement is collected once, a hazardous Movement delivered once and a Delivery received once; a different second one is a 409

A Collection's `movementId`, a Delivery's `deliveryId` (a hazardous Movement's is its Movement ID) and
a Receipt's `deliveryId` each have a unique index. When a `POST /movements/{movementId}/collection`,
`POST /movements/{movementId}/haz-delivery` or `POST /deliveries/{deliveryId}/receipt` finds the key taken,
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

Another organisation's request for the same key is a `409` too: it isn't a resubmission.

**Risk accepted:** an undocumented receipt (`POST /receipts`) mints a new undocumented receipt ID
every time, so it has no key the client sends to find a resubmission by. One sent again as a new request records a second one,
as do `POST /movements` and `POST /deliveries`.

## A request records one Delivery, and a hazardous Delivery can't be cancelled

`POST /deliveries` records one Delivery of one or more non-hazardous Movements, under a minted
Delivery ID; a hazardous Movement in it is a 400. A hazardous Movement is delivered on its own, with
`POST /movements/{movementId}/haz-delivery`, under its Movement ID. Any organisation can deliver a
Movement, not only its creator, as for a Collection. `DELETE /deliveries/{deliveryId}` cancels a
non-hazardous Delivery, keeping it marked `isCancelled`; a hazardous one is a 409, decided from the
stored Delivery's `wasteType`. A non-hazardous Movement can be in more than one Delivery. A cancelled
Delivery is left out of Movement details, with its Receipt, but a Receipt can still be recorded
against it. A cancelled Movement can still be delivered by either route, as cancelling a Movement
changes nothing that refers to it.

The first failing check decides the response:

- `POST /deliveries`: an unknown Movement (400), then a hazardous one (400).
- `haz-delivery`: an unknown Movement (404), then a non-hazardous one (400), then the unique key (a
  resubmission, or 409). A cancelled Movement is not checked for: it was a 410 until 2026-12-24.
- `DELETE`: not the organisation's (404), then cancelled (410), then hazardous (409).

**Why:** a request used to split its Movements into several Deliveries, which made it unclear what
reading or cancelling "the" Delivery meant. A non-hazardous Delivery ID is minted, so a cancelled one
can stay and the Movements be delivered again under a new ID. A hazardous Delivery ID is its Movement
ID: kept cancelled, it would use up the Movement's only possible Delivery ID, and removing it would
let the ID be reused, which we decided against.

**Risk accepted:** a hazardous Delivery recorded in error can't be withdrawn. There's no `PUT` for
Deliveries either.

## Every history entry is a user's action

Every change to an entity's document has a history entry, in its version's `history` collection,
referring by `requestId` to the request the user sent. The service never changes a document on its
own: no derived status, cascade or background fix-up.

- **Collecting, delivering or receiving a Movement leaves the Movement untouched.** Each creates its
  own entity, so a Movement's journey is found from the entities that refer to it (its Collection by
  `movementId`, its Deliveries by `movementIds`, and their Receipts by those Deliveries'
  `deliveryId`s), not from its history. A future "Movement delivered" message can be built from the
  `delivery / created` entry and the Delivery's `movementIds`.
- **Documents created as a direct result of a request are recorded under it.** The Delivery a
  `POST /deliveries` records gets an ordinary `created` entry with the user's `requestId`, though its
  ID and waste type were worked out by the service. It's the request's direct result, in its
  transaction, not a later change of the service's own.

**Why:** regulators are shown history as the record of what each user did, and only that. Every
change has to trace back to a request the user sent.

**Rejected:**

- **A Movement status** (`CREATED → COLLECTED → DELIVERED → RECEIVED`), updated by those requests:
  it's a change the user never made to that Movement, it couldn't be worked out from the Movement's
  own payloads, and one `POST /deliveries` would update many Movements under an optimistic lock, so
  concurrent requests on one Movement would conflict.
- **Extra Movement entries** (`delivered`, `received`) with no change of revision: they'd break the
  unique `{ entityType, entityId, revision }` index, and give history two meanings.
- **Marking by-products** (e.g. `cause: "undocumented-receipt"`): a field for one case, when the
  request already tells. (An undocumented Receipt no longer creates a Delivery at all: see "An
  undocumented Receipt is its own entity".)

## History is event-only, in one collection

A history entry says what happened (`action`), to which document (`entityType`, `entityId`, its
`_id`), at which `revision`, because of which request (`requestId`), when (`createdAt`, the
document's `updatedAt`), and why (`reason`: the `x-reason` header every `PUT` and `DELETE` sends,
`Created` for a create). It holds no entity state and no actor, and is never changed once written.
It's written by `entityStore`, the one place entity documents are written, in the same transaction
as the change (`recordRequest`), so history and the current state can never disagree. `entityStore` refuses
to write outside a transaction (`MissingTransactionError`), so a document is never stored without its
entry, and a route's transaction is `recordRequest`'s, which stores the user's request first.

**Why:**

- **State comes from payloads.** Live documents hold only the few business fields lookups read; the
  full data is the request payload. Business fields at any revision are worked out again from the
  payloads, through the version's data module. The IDs that aren't in the body come from the live
  document instead: a minted `deliveryId` (the non-hazardous Delivery of a `POST /deliveries`), a
  minted `undocumentedReceiptId`, and the Movements grouped into a Delivery. IDs are set when
  a document is created and never change, so history needn't capture them. The target sent in the
  URL is on the request, in `params`.
- **One collection.** Every entry has the same shape whatever the entity, so the validator is flat,
  `entityType` is an enum, everything one request changed is one query by `requestId`, and changing
  an entity's business fields never touches the history schema.
- **Refers to the request, doesn't copy it.** Personal data stays in one place (`requests`), where it
  can be encrypted, given a retention period or restricted without touching history. The actor is on
  the request, as each change can come from a different software provider.
- **Immutable.** It's an audit record, like a request, so a message built from an entry is the same
  whenever it's built.
- **`reason` is on the entry, not only on the request,** because it's about the change: regulators
  need to see why each user changed something, next to what changed. It's required, so a create gets
  a fixed `Created` rather than nothing.
- **`entityId` is `_id`,** as a public ID can be shared between entities: a hazardous Delivery's
  `deliveryId` is its Movement's `movementId`.

**Prepared for:** future updates will use `revision` as an optimistic lock (`updateOne({ _id,
revision })`, `$inc: { revision: 1 }`, a conflict when nothing matched) and write the entry for the
new revision. An update sends the whole document, so its business fields come from its own
payload. `action` already allows `updated` and `cancelled`. A cancel is recorded as `cancelled`
whichever way the document is cancelled:

- **A Movement or Delivery is cancelled with a soft delete:** an update that sets a field such as
  `isCancelled`, with a `cancelled` entry. The document stays.
- **A Collection or Receipt is cancelled by deleting it:** its document is removed, with a
  `cancelled` entry for the next revision. Its history stays, and what it was for (`movementId` or `deliveryId`) stays
  on the request that created it, in `params`. Removing it frees its unique key, so a new Collection
  or Receipt can be recorded for the same target.

The outbox is designed later; whatever its shape, it's written in the same transaction as the
change.

**Rejected:**

- **A snapshot after the change**: each entity's snapshot has a different shape, forcing one
  collection per entity or a `oneOf` validator, and every change to an entity's fields would change
  history's schema, for little gain over the payload.
- **A snapshot before the change**, as waste-movement-backend's `waste-inputs-history` does: creates
  have no entry, and an entry pairs one writer's identity with another writer's state.
- **One collection per entity**: with event-only entries, four identical schemas for no gain.
- **Copying the payload or actor onto each entry**: a second copy of personal data, repeated on
  every entry.

**Risk accepted:** past business fields aren't stored and have to be recomputed: one read of the
request's payload, as an update sends the whole document. A duplicate key on the history index would
be misread as "already stored" by `insertOnce`, but can't happen: a created document's `_id` is new,
and an update's optimistic lock fails before its entry is written.

## A Movement is changed by `PUT` and `DELETE`, each a new revision with its history entry

`PUT /movements/{movementId}` updates a Movement: the whole body, validated as `POST /movements`
is. `DELETE /movements/{movementId}` cancels it: a soft delete that sets `isCancelled`, so the
document and its history stay. Each is stored as "Prepared for" under "History is event-only"
describes: the request in `requests`, then `entityStore.reviseOne` sets the business fields worked
out from the body (`isHazardous`, or `isCancelled`), locking on the `revision` read
(`updateOne({ _id, revision }, { $set, $inc: { revision: 1 } })`), and writes the `updated` or
`cancelled` entry for the new revision, all in `recordRequest`'s transaction. The document's own
`requestId` stays the creating request's; the change's is on its entry.

- **The latest body** is the payload of the request on the entry for the document's current
  revision, so `GET` reads the Movement, that entry and that request. The API's `meta.revision`
  counts from 1, the stored `revision` from 0.
- **The same body again changes nothing.** A `PUT` whose `payloadHash` matches the current
  revision's request is answered `200` and stores nothing, not even its request, as a resubmitted
  Collection is.
- **A `DELETE` sends no body,** so its stored request's `payload` is JSON `null`.
- **Of two changes at once,** the second's lock matches nothing, so it's a `409` and its
  transaction stores nothing.

**Why:** it's the design history was prepared for, so history and the live document can't disagree,
and personal data stays only in `requests`.

## Every `PUT` and `DELETE` sends an `x-reason`, as a Display String

The reason is required on every `PUT` and `DELETE`, however much changes, as the API schemas say
(`schemas/common/reason.schema.json`): an RFC 9651 Display String, `%"…"`, with non-ASCII bytes, `%`
and `"` percent-encoded as lower-case UTF-8 hex. The service checks it's valid UTF-8, not blank, and
at most 280 characters once decoded, which the schema's pattern can't count, and stores the decoded
text as the history entry's `reason`. A missing or invalid one is a `400` pointing at `/x-reason`.

**Why:** a history entry's `reason` is required, so every change needs one, and a Display String
carries any text, Welsh included, in a header, which only allows ASCII.

**Rejected:** requiring a reason only when certain fields change (a waste item's `classification` or
`physicalDetails`, `supportingReferences`, `specialHandlingRequirements` or `brokerOrDealer`), as
DWTC-322's scenarios first asked: a change without one would need a made-up `reason`, and the API
schemas require it for every change.

## Another organisation's Movement is a 404, the same as an unknown ID; a cancelled one is a 410

Reading, updating or cancelling a Movement another organisation created gets the same `404` as an ID
that was never issued, word for word. A cancelled Movement's `GET` and `PUT` are `410 Gone`, and so
is a second `DELETE`. A cancellation can't be undone.

**Why:** a different answer would let anyone find out which Movement IDs exist. `410` tells a
cancelled Movement apart from an ID that was never issued, as the API schemas' `openapi.json` does.

## A Collection is changed by `PUT` and `DELETE`, a cancelled one removed and then a `404`

`PUT /movements/{movementId}/collection` corrects a Collection as `PUT /movements/{movementId}`
updates a Movement: the whole body, validated as its `POST` is, a new revision through
`entityStore.reviseOne` with an `updated` entry, and the same body again changing nothing. It has no
business fields to work out again, so only `revision` and `updatedAt` change.
`DELETE /movements/{movementId}/collection` cancels it as "Prepared for" under "History is
event-only" describes: `entityStore.removeOne` deletes it, locking on the `revision` read
(`deleteOne({ _id, revision })`, a `409` when nothing matched), and writes the `cancelled` entry for
the next revision, which outlives it. Removing it frees its unique `movementId`, so a new Collection
can be recorded for the Movement, as the API schemas say.

- **A cancelled Collection is a `404`** for its `GET`, `PUT` and `DELETE`, the same as if none had
  been recorded, until a new one is. With the document gone, nothing is looked up to tell the two
  apart. The cancellation is still audited: its `DELETE` request and its `cancelled` history entry
  are kept.
- **Another organisation's Collection is a `404`, word for word as for an ID never issued**, as for a
  Movement. So is a missing Collection for a Movement the organisation didn't create.
- **A Movement of the organisation's with no Collection, never recorded or cancelled, is a `404`
  saying none has been recorded,** as the API schemas' `collectionNotRecorded` example does: that
  doesn't tell anyone else anything.
- **A cancelled Movement still has its Collection,** as the API schemas say, so these routes don't
  check whether the Movement is cancelled.

**Why:** it's the design history was prepared for, and it keeps a Movement to one Collection at a
time with the unique index that already does so. A `404` for a cancelled Collection needs no lookup
beyond the Collection itself.

**Rejected:** a soft delete (`isCancelled`) as for a Movement: the unique index on `movementId` would
need to become partial for a new Collection to be recorded, and every read would need to skip
cancelled ones; and history entries carrying the `movementId`, which would put an entity's business
field on every entry, against "History is event-only". And a `410` for a cancelled Collection, as for
a cancelled Movement: with the document removed, it needed the cancelling `DELETE` found on an extra
`params.movementId` index on `requests`.

## A Receipt against a Delivery is changed by `PUT` and `DELETE`, a cancelled one removed and then a `404`

A Receipt recorded against a Delivery is corrected and cancelled at
`/deliveries/{deliveryId}/receipt` as a Collection is: a `PUT` replaces the whole body, validated as
its `POST` is, through `entityStore.reviseOne` with an `updated` entry, and the same body again
changes nothing; a `DELETE` removes it with `entityStore.removeOne`, writing the `cancelled` entry,
and its request and history are kept. Its Delivery is untouched.

- **Another organisation's Receipt is a `404` as for an ID never issued**, as is a missing Receipt
  for a Delivery the organisation didn't record.
- **A cancelled Receipt is a `404` saying none has been recorded,** as is a Delivery of the
  organisation's with no Receipt: the document is gone, and nothing is looked up to tell the two
  apart. A new Receipt can then be recorded with its `POST`.
- **A change is logged against the Delivery's Movements,** as its `POST` is.

**Why:** the same model as a Collection, so the two events recorded against another are changed the
same way.

## An undocumented Receipt is its own entity, with its own ID, collection and routes

`POST /receipts` records a Receipt with no prior Delivery. It mints an `undocumentedReceiptId` from
waste-tracking-id-backend (the same sequence as Movement and Delivery IDs, so it never matches one),
stores an `undocumented-receipt` in its own collection, `undocumented-receipts`, keyed by that ID,
and returns it. It creates no Delivery and refers to no Movement. It's read, corrected and cancelled
at `/receipts/{undocumentedReceiptId}`, by routes of its own (`*-undocumented-receipt.js`), in the
same way as a Receipt against a Delivery: a `PUT` replaces the whole body as a new revision, a
`DELETE` removes it, keeping its request and history.

- **Never recorded, cancelled, or another organisation's are the same `404`**
  (`Undocumented receipt ID not recognised`). With no parent entity, there's nothing to say "none
  has been recorded" about. A cancelled one can't be recorded again: `POST /receipts` mints a new ID.
- **Neither kind's routes recognise the other's ID.** They're different collections, so there's
  nothing to check: an undocumented receipt ID isn't a Delivery, and a Delivery ID isn't an
  undocumented Receipt.
- **History calls it `undocumented-receipt`,** so the record shown to regulators tells the two
  kinds apart without reading the request.
- **No `wasteType`.** Nothing reads it, and its waste items are on its request.
- **Its journey is logged against its own ID** (`span.id`), as it has no Movement or Delivery.

**Why:** the two kinds had diverged: different bodies and checks (`wasteReferenceDataChecks` only on
the undocumented one), responses, paths and journeys. Kept together, every Delivery reader had to
allow for an empty Delivery that was never delivered, a Receipt's kind was worked out from another
collection on every request, and each new difference was another option on a shared route factory.
Callers were also handed a Delivery ID for a Delivery that never happened.

**Rejected:**

- **An empty Delivery behind each undocumented Receipt, with one set of routes for both kinds**
  (what this replaces, and API design D-041). It kept the kinds from drifting apart by force, which
  is the coupling this removes; see "Why".
- **Separate storage, still served by one route factory:** it keeps the coupling in the routes.
- **Keeping the name `deliveryId` on the wire:** it tells callers they hold a Delivery. `receiptId`
  would blur the two kinds, as a Receipt against a Delivery is addressed by its `deliveryId`.
- **Reusing `entityType: "receipt"`:** history readers would need the request's path to tell the
  kinds apart.

**Accepted:** the two kinds' data modules and routes are near copies of each other, on purpose, so
each can change on its own.
