# The history collection

`beta-3-g<N>-history` records every change of state to beta-3's entities (Movements, Collections,
Deliveries and Receipts), as the user's own actions. Its stored shape is
[history.schema.json](history.schema.json), its indexes [history.indexes.json](history.indexes.json)
and stored examples [history.examples.json](history.examples.json). What the other collections hold,
and the conventions every DB schema follows, are in [the DB schemas README](../README.md). Why it's
shaped this way is in [decisions](../../../../../../docs/decisions.md).

## Why it exists

Without it, nothing records how an entity got to its current state. That's harmless while entities
are only created, but once updates and cancellations arrive:

- **What happened would be lost.** An update overwrites the document: nothing would say what it was
  before, who changed it, with which request, or when.
- **Regulators need to see exactly what each user did, and only that.** Every change must trace back
  to a request the user sent.
- **The outbox needs a record of each change**, written in the same transaction as the change.

`waste-movement-backend`'s `waste-inputs-history` copies the whole previous document before each
update. That doesn't record creates, doesn't say what kind of change it was, pairs the previous
writer's identity with the state that writer left, and copies personal data that beta-3 keeps only
in `requests`.

`requests` itself has no history: a request is stored once and never changed.

## The rule

> **Every history entry is a user's action.** Each change to an entity comes from a request the user
> sent, and its history entry refers to that request by `requestId`. The service never changes a
> document on its own.

- **Collecting, delivering or receiving a Movement doesn't change the Movement.** Each creates its own
  entity. A Movement's journey is found from the entities that refer to it: its Collection by
  `movementId`, its Deliveries by `movementIds`, and their Receipts by those Deliveries'
  `deliveryId`s, not from the Movement's history.
- **Documents created as a direct result of a request are still recorded under that request.**
  `POST /deliveries` splits one submission into several Deliveries. Each gets a `created` entry with
  the user's `requestId`, so every revision of every document has an entry.
- **An undocumented Receipt is an entity of its own** (`undocumented-receipt`), with no Delivery or
  Movement: `POST /receipts` creates only it.

## What an entry holds

An entry says what happened, to which document, at which revision, because of which request, and
why. It holds no entity state, and no actor: who sent the request (`orgId`, `clientId`,
`clientName`) and what they sent (`payload`) are on the request, in `requests`.

| Field        | Is                                                                                   |
| ------------ | ------------------------------------------------------------------------------------ |
| `entityType` | `movement`, `collection`, `delivery`, `receipt` or `undocumented-receipt`            |
| `entityId`   | the live document's `_id`, not its public ID: a `deliveryId` can repeat              |
| `revision`   | the live document's `revision` after this change; unique per document                |
| `action`     | `created` by a `POST`, `updated` by a `PUT`, `cancelled` by a `DELETE`               |
| `requestId`  | the request the user sent, in `requests`                                             |
| `reason`     | why: the `x-reason` header every `PUT` and `DELETE` sends; `Created` for a create    |
| `createdAt`  | when the change happened: the live document's `updatedAt`, so the two never disagree |

An entry is inserted once and never changed, so it has no `updatedAt`. A live document's `revision`
is always its latest entry's, and its `requestId` stays that of the request that created it.

## What a request writes

| Request                                              | Live documents                          | History entries                               |
| ---------------------------------------------------- | --------------------------------------- | --------------------------------------------- |
| `POST /movements`                                    | 1 movement                              | 1 `movement / created`                        |
| `POST /movements/{id}/collection`                    | 1 collection (movement untouched)       | 1 `collection / created`                      |
| `POST /deliveries` (n hazardous + any non-hazardous) | 1 delivery per group                    | 1 `delivery / created` each, same `requestId` |
| `POST /deliveries/{id}/receipt`                      | 1 receipt (delivery untouched)          | 1 `receipt / created`                         |
| `POST /receipts` (undocumented)                      | 1 undocumented receipt                  | 1 `undocumented-receipt / created`            |
| `PUT /movements/{id}`                                | 1 movement, next revision               | 1 `movement / updated`                        |
| `DELETE /movements/{id}`                             | 1 movement, marked `isCancelled`        | 1 `movement / cancelled`                      |
| `PUT /movements/{id}/collection`                     | 1 collection, next revision             | 1 `collection / updated`                      |
| `DELETE /movements/{id}/collection`                  | 1 collection, removed                   | 1 `collection / cancelled`                    |
| `PUT /deliveries/{id}/receipt`                       | 1 receipt, next revision                | 1 `receipt / updated`                         |
| `DELETE /deliveries/{id}/receipt`                    | 1 receipt, removed (delivery untouched) | 1 `receipt / cancelled`                       |
| `PUT /receipts/{id}`                                 | 1 undocumented receipt, next revision   | 1 `undocumented-receipt / updated`            |
| `DELETE /receipts/{id}`                              | 1 undocumented receipt, removed         | 1 `undocumented-receipt / cancelled`          |

A resubmission answered from what's already stored (`insertOnce`), or a `409`, aborts the
transaction. It leaves no history, just as it leaves no request. Nor does a `PUT` sending the
Movement's or Collection's current body again, which stores nothing.

## Writing history (in code)

Nothing to do. [entityStore](../../../../../common/data/entity-store.js), the one place entity
documents are written, writes each document's entry with it, made by
[newEntry](../../../../../common/data/history-entry.js):

- `insertOne` and `insertMany` write one `created` entry per document, with the same session.
- `reviseOne` writes a change: it sets the business fields with one more `revision`, locked on the
  revision read (`updateOne({ _id, revision })`, a `ConcurrentChangeError`, so a `409`, when
  nothing matched), then writes the entry for the new revision, with the changing request's
  `requestId` and the decoded `x-reason` as its `reason`. The document's own `requestId` stays the
  creating request's.
- `removeOne` cancels by removing, as for a Collection: `deleteOne({ _id, revision })`, the same
  `ConcurrentChangeError` when nothing matched, then the `cancelled` entry for `revision + 1`, which
  outlives the document. Its `entityId` then finds nothing, but the request that created it still
  says what it was for, in `params`.
- They all refuse to write anything without a session in an active transaction
  (`MissingTransactionError`), where the document could commit without its entry. A route's
  transaction is [recordRequest](../../../../../common/data/record-request.js)'s, which stores the
  user's request first, so the request an entry names is stored with it.
- A data-module test writes through `withTransaction`, without storing a request.

To read it back, `version.history.findEntityHistory(db, entityType, entityId)` (oldest revision
first), `version.history.findRevisionEntry(db, entityType, entityId, revision)` (one revision's
entry: for the current one, its request holds the latest body, which is how `GET /movements/{id}`
and `GET /movements/{id}/collection` read it) and `version.history.findRequestHistory(db, requestId)` (everything one request changed,
including what the service created behind the scenes; changed together, so in no particular order).

## Looking history up (by hand)

```js
// mongosh, on the service's database
const prefix = 'beta-3-g<N>' // <N> is DATA_GENERATION, in ../../generation.js

// one document's history, oldest first. A deliveryId isn't unique (a
// resubmitted hazardous Movement repeats it), so list every Delivery with it,
// or narrow by the x-request-id that created the one you mean
db[`${prefix}-deliveries`]
  .find({ deliveryId: '<deliveryId>' })
  .forEach((delivery) =>
    printjson({
      delivery,
      history: db[`${prefix}-history`]
        .find({ entityType: 'delivery', entityId: delivery._id })
        .sort({ revision: 1 })
        .toArray()
    })
  )

// everything one request changed, from the x-request-id a client quotes
db[`${prefix}-history`].find({ requestId: '<x-request-id>' }).sort({ _id: 1 })

// who made a change, why, where they sent it, and what they sent: from one entry,
// found above. A Collection's or Receipt's target is in `params`, from the URL
const entry = db[`${prefix}-history`].findOne({ _id: ObjectId('<entry _id>') })
const request = db[`${prefix}-requests`].findOne({ requestId: entry.requestId })
printjson({
  orgId: request.orgId,
  clientId: request.clientId,
  clientName: request.clientName,
  sentTo: `${request.method} ${request.path}`,
  params: request.params,
  reason: entry.reason,
  body: JSON.parse(request.payload.toString('utf8'))
})

// a Movement's journey: the entities that refer to it. A Receipt refers to its
// Delivery, not the Movement, so it's found through every Delivery the
// Movement was in
db[`${prefix}-collections`].find({ movementId: '<movementId>' })
const deliveryIds = db[`${prefix}-deliveries`].distinct('deliveryId', {
  movementIds: '<movementId>'
})
db[`${prefix}-receipts`].find({ deliveryId: { $in: deliveryIds } })
```

## Limitations

- **Past business fields aren't stored.** They're worked out again from the requests: their
  payloads, and the target sent in the URL, in `params`. The IDs the service works out (a minted
  `deliveryId`, the Movements grouped into a Delivery) are read from the live document, which is
  reliable because IDs never change.
- **A Movement's history doesn't show its journey.** Collections, deliveries and receipts are separate
  entities: the Collection and Deliveries found by `movementId`, the Receipts by those Deliveries'
  `deliveryId`s.
- **Only what was stored has history.** A rejected request (`400`, `404`, `409`) or a resubmission
  answered from what's already stored writes nothing. It's in the logs only, as with `requests`.
- **History lasts for one generation.** Bumping `DATA_GENERATION` starts on empty collections, and
  history is not migrated.
- **Reads assume the primary,** as for [requests](../request/README.md#limitations).

## Prepared for, not built

- **Updating and cancelling Deliveries.** Movements, Collections and Receipts are changed through
  `entityStore.reviseOne` and `removeOne` (see above); Deliveries will be too.
  - **A Delivery is cancelled, not removed,** as a Movement is: a change that sets a field such as
    `isCancelled`, with `action: "cancelled"`.
- **Outbox.** Written in the same transaction as the change and its entry, most likely by
  `entityStore`, next to the history write. A message can be built at any time from an entry and the
  request it refers to, as both are immutable, plus the live document for the IDs not in the body
  (see Limitations). How it's stored, grouped and ordered is designed later.
