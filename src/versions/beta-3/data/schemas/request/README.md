# The requests collection

`beta-3-g<N>-requests` holds every accepted request, once: who sent it, where to, and its body. Its stored shape
is [request.schema.json](request.schema.json), its indexes [request.indexes.json](request.indexes.json)
and stored examples [request.examples.json](request.examples.json). What the other collections hold,
and the conventions every DB schema follows, are in [the DB schemas README](../README.md).

## Why it exists

Every accepted request's body is stored once, in `beta-3-g<N>-requests`, instead of inside each
document the request creates:

- **Personal data in one place.** A request body may hold personal data (names, addresses, phone
  numbers). Kept apart from the entities, it can be encrypted, given a retention period or locked
  down in one place, without touching movements, collections, deliveries or receipts.
- **No copies.** One request can create several entities: `POST /deliveries` records a Delivery for
  the non-hazardous Movements and one per hazardous Movement, and `POST /receipts` an empty Delivery
  and its Receipt. Each used to keep a whole copy of the body.
- **One place to trace a request.** `requestId` is the trace ID: the `x-request-id` the API returns,
  the ID in the logs, and the `requestId` in an error response. Whatever a client or a log quotes
  finds the request, and from it everything it created.
- **History.** Every history entry refers to the request behind its change the same way (see
  [the history README](../history/README.md)).

A request is only kept if it stored something: it's written in the same transaction as its
entities, so a `409`, or a resubmission answered from what's stored, keeps nothing.

## Storing a request (in code)

A route that stores something wraps its entity writes in `record`, which its handler gets from
[betaHandler](../../../../../common/beta-handler.js). `record` calls
[recordRequest](../../../../../common/data/record-request.js), which inserts the request first and
then runs the writes it's given with the transaction's session. The stored request comes from
[storedRequestOf](../../../../../common/stored-request.js), which takes the route's `method`, `path`
and validated `params` and the body from the Hapi request, so a target sent in the URL is kept too.
Entities get only `orgId` and `requestId`; the body goes to the request:

```js
handler: betaHandler(version, async (context) => {
  const { request, orgId, requestId, record, respond } = context

  await record((session) =>
    version.movements.createMovementRecord(
      request.db,
      { movementId, orgId, requestId, payload: request.payload },
      { session }
    )
  )
  …
})
```

- Pass `{ session }` to every write inside it, or that write isn't part of the transaction.
- A data module may read `payload` to work out a business field (e.g. `isHazardous`), but must not
  store it.
- Wrap it in `insertOnce` for an entity that's recorded once (see the existing routes). Don't add a
  retry around it: the driver already re-runs the transaction on a transient error and retries a
  commit whose result is unknown.
- To read a request back, `version.requests.findRequestRecord(db, requestId)`, and
  [fromPayload](../../../../../common/data/payload.js) turns its `payload` back into the body.

## Looking a request up (by hand)

Start from the `x-request-id` a client quotes, or the trace ID in the logs:

```js
// mongosh, on the service's database
const prefix = 'beta-3-g<N>' // <N> is DATA_GENERATION, in ../../generation.js
const request = db[`${prefix}-requests`].findOne({
  requestId: '<x-request-id>'
})
JSON.parse(request.payload.toString('utf8')) // the body as sent
request.clientId // the software provider, and request.orgId the organisation

// what it created
db[`${prefix}-movements`].find({ requestId: '<x-request-id>' })
db[`${prefix}-deliveries`].find({ requestId: '<x-request-id>' })
```

Going the other way, an entity's `requestId` finds the request that created it. Only a request that
stored something is there: a rejected one (`400`, `404`, `409`) is in the logs only.

## Limitations

- **A request the external API sends again is a `500`.** If the external API's 5-second timeout
  fires, or the response is lost, after a `POST /movements`, `POST /deliveries` or `POST /receipts`
  was stored, it sends the request again with the same trace ID, which is already stored. Nothing
  more is stored. A Collection or Receipt sent again is answered `201` by its own unique key. See
  [decisions](../../../../../../docs/decisions.md).
- **A client calling twice stores twice.** Each call is a new request with a new trace ID, so a
  second identical `POST /movements`, `POST /deliveries` or `POST /receipts` creates a second record.
  Collections and Receipts are protected by their unique keys.
- **Reads assume the primary.** With `MONGO_READ_PREFERENCE` set to a secondary mode, a read can
  reach a secondary that hasn't applied a write yet: `insertOnce` can answer a resubmitted Collection
  or Receipt with a false `500` (it reads the entity, then its request), a Collection or Receipt sent
  straight after its Movement or Delivery can get a wrong `404`, and `syncDataSchemas` can fail boot
  on a new generation. Reading those from the primary would fix it; the shared Compose stack sets
  `primary`.
- **MongoDB must be a replica set** (or a sharded cluster): every write is a transaction, which a
  standalone `mongod` can't run.
