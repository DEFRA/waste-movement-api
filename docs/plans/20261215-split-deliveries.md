# Pitch: one Delivery per request

Split `POST /deliveries` into a hazardous and a non-hazardous endpoint, so every request records
exactly one Delivery, and add `GET` and `DELETE` for a Delivery by its ID.

## Problem

`POST /deliveries` (beta-3) takes any mix of Movement IDs and quietly turns them into several
Deliveries:

- **one** Delivery, with a freshly minted ID, for all the non-hazardous Movements, and
- **one Delivery per hazardous Movement**, whose Delivery ID *is* its Movement ID.

So a single request returns a `deliveries[]` array of unpredictable length, and the caller only
learns how its Movements were grouped from the response:

```json
// POST /deliveries  { "movementIds": ["25HRA0B2", "25HRZ9X7", "25HRA0B3"], ... }
{
  "data": {
    "deliveries": [
      { "deliveryId": "25KMT4Z9", "movementIds": ["25HRA0B2", "25HRA0B3"], "wasteType": "NON_HAZARDOUS" },
      { "deliveryId": "25HRZ9X7", "movementIds": ["25HRZ9X7"],             "wasteType": "HAZARDOUS" }
    ]
  }
}
```

The two kinds behave differently, but they're created together. They only share the `requestId`
of the request that created them. That makes the next step hard. We want `GET` and `DELETE` for
Deliveries, as Movements, Collections and Receipts already have, and those are naturally
per-`deliveryId`. With today's shape, though, the Deliveries from one request belong together, so
reading or cancelling one of them raises questions we can't answer well. Is it one Delivery, or
every Delivery the request created? What does cancelling the hazardous half of a mixed request
mean?

The two kinds also differ in the way that matters for cancelling:

- A **non-hazardous** Delivery ID is minted fresh, so it is never reused. A cancelled one can
  stay where it is, and recording the same Movements again just mints a new ID.
- A **hazardous** Delivery ID is the Movement ID. Each hazardous Movement has exactly one possible
  Delivery ID, so if a cancelled Delivery kept that ID, the Movement could never be delivered
  again.

There's also a data bug nearby. `deliveryId` isn't unique. Submitting a hazardous Movement a
second time stores a second record with the same `deliveryId`. The readers
(`findDeliveryMovementIds`, `findDeliverySummary`) work around this by merging every record with
that ID.

## Solution

### Two ways in, one Delivery out

| Endpoint | For | Delivery ID |
|---|---|---|
| `POST /deliveries` | one or more **non-hazardous** Movements | minted |
| `POST /movements/{movementId}/haz-delivery` | one **hazardous** Movement | the Movement ID |
| `GET /deliveries/{deliveryId}` | either kind | — |
| `DELETE /deliveries/{deliveryId}` | non-hazardous only | — |

Both `POST`s return the same response, with a single ID:

```json
{ "data": { "deliveryId": "25KMT4Z9" }, "validation": { "warnings": [] } }
```

The hazardous endpoint is nested under the Movement because a hazardous Delivery is one-to-one
with its Movement, as a Collection is (`POST /movements/{movementId}/collection`). The `haz-`
prefix says the endpoint is for hazardous Movements only. The nesting says "one per Movement"
without a schema rule needing to.

### `POST /deliveries` (non-hazardous)

- It keeps today's path and body: `movementIds[]`, `carrier`, `deliveryDateTime`, `deliverySite`,
  `supportingReferences`. Duplicate Movement IDs are removed, as now.
- **If any Movement is hazardous, the request returns 400**, naming each one:
  `Hazardous Movement(s) must be delivered individually: 25HRZ9X7`. The caller has to choose
  explicitly; we no longer split the request for them.
- It mints one `deliveryId` and stores one record.

### `POST /movements/{movementId}/haz-delivery` (hazardous)

- The body is the same as above, without `movementIds`. The Movement is in the path.
- **A non-hazardous Movement is rejected: 400** `Movement 25HRA0B2 is not hazardous; record it with POST /deliveries`.
- It stores `deliveryId = movementId`, `movementIds: [movementId]`, `wasteType: HAZARDOUS`.
- Repeats go through `insertOnce`, as for Collection. Sending **the same request again** succeeds
  without storing anything, so a caller can safely retry after a timeout. A **different second
  Delivery** for the Movement returns **409**.

### Checks on the Movements, for both `POST`s

These follow the rules `find-own-movement.js` already has. Today's `POST /deliveries` doesn't
apply them; the new endpoints do:

- An unknown Movement, or another organisation's, returns **404** `Movement ID not recognised`.
  Both get the same response, so nobody can find out which IDs exist.
- A cancelled Movement returns **410**.

### `GET /deliveries/{deliveryId}`

- It returns `200` with `data` holding the body of the request that recorded the Delivery (found
  with `findCurrentRequest`, as for Collection). Next to that body are the fields the caller
  didn't send: `deliveryId`, `movementIds` and `wasteType`. `meta` is the usual `event-meta`.
- An unknown ID, or another organisation's Delivery, returns 404. A cancelled Delivery returns
  410, as for Movements.

### `DELETE /deliveries/{deliveryId}`

- It needs an `x-reason` header and no body, as the other cancels do.
- A **non-hazardous Delivery is soft-cancelled**, as `cancelMovementRecord` does: it sets
  `isCancelled: true` and writes the next revision and a `cancelled` history entry. The record,
  and its ID, stay. The response is `204`. After that, `GET` and a second `DELETE` return 410.
  Recording the same Movements again creates a new Delivery with a new ID.
- A **hazardous Delivery can't be cancelled: 409**
  `Delivery 25HRZ9X7 is hazardous and cannot be cancelled`. The request itself is valid; it's
  the Delivery that can't be cancelled. If the record stayed, the Movement's only possible
  Delivery ID would be used up for good. Removing it instead would let the ID be reused, which we
  decided against. The ownership check runs first, so another organisation's Delivery is still a
  404.

### Receipts are unaffected

A Receipt depends only on its `deliveryId` existing, not on the Delivery's state. Cancelling a
Delivery leaves its Receipt alone, and a Receipt can still be recorded against a cancelled
Delivery. This already works, because `findDeliveryMovementIds` ignores `isCancelled`. A test
pins it so it can't be broken by accident.

### Data

- **A unique index on `deliveryId`.** It backs the hazardous 409 at the database, so a second
  record can't be written even under a race.
  - `findDeliveryMovementIds` and `findDeliverySummary` go back to reading a single document.
  - The NOTE on `createDeliveryRecords` is no longer true and is removed.
- `createDeliveryRecords(groupings[])` becomes `createDeliveryRecord(one)`, with the same envelope
  (`orgId`, `requestId`) and `isCancelled: false`. There's a new `cancelDeliveryRecord`.
- An index change means **bumping `DATA_GENERATION`** (6 → 7) in `data/generation.js`. The service
  starts on new, empty `beta-3-g7-*` collections, so existing duplicate `deliveryId`s can't stop
  the new index from being built. There's no migration, since beta data is disposable.

### Schemas (`schemas/delivery/`)

| File | Change |
|---|---|
| `delivery-details` | **new**: the shared body fields, without `movementIds` |
| `record-delivery-request` | `movementIds` + `$ref` to `delivery-details` |
| `hazardous-delivery` | **new**: `$ref` to `delivery-details` only |
| `record-delivery-response` | `data: { deliveryId }`, used by both `POST`s |
| `get-delivery-response` | **new**: `data` = details + `deliveryId`, `movementIds`, `wasteType`; `meta` |
| `delivery-id-params` | **new** |
| `delivery-item` | **deleted**, along with the `mixedWasteTypes` examples |

`openapi.json` gets the three new operations and updated notes for `POST /deliveries`. Every
schema keeps a test beside it, as the schemas README requires.

### Journey

- Both `POST`s keep `delivery-recorded`, with one journey entry `{ movementId, deliveryId }` per
  Movement.
- `DELETE` adds `delivery-cancelled`.

### Tests

- **`POST /deliveries`:**
  - a batch of non-hazardous Movements returns one `deliveryId`
  - a batch with a hazardous Movement returns 400
  - another organisation's Movement returns 404
  - a cancelled Movement returns 410
- **`POST /movements/{id}/haz-delivery`:**
  - returns 201 with `deliveryId === movementId`
  - the same request again succeeds without storing anything
  - a different second request returns 409
  - a non-hazardous Movement is rejected with 400
  - an unknown Movement, or another organisation's, returns 404
  - a cancelled Movement returns 410
- **`GET`:**
  - either kind returns 200 with `movementIds` and `wasteType`
  - another organisation's Delivery returns 404
  - an undocumented-Receipt Delivery returns 404
  - a cancelled Delivery returns 410
- **`DELETE`:**
  - a non-hazardous Delivery returns 204, after which `GET` returns 410
  - a second `DELETE` returns 410
  - a hazardous Delivery returns 409
  - a missing `x-reason` returns 400
- **Receipt:** one can still be recorded against a cancelled Delivery.
- **Data:** a duplicate `deliveryId` is a duplicate-key error.

## Rabbit holes

- **Undocumented Receipts currently write Deliveries too.** `createUndocumentedDeliveryRecord`
  stores a Delivery with `movementIds: []` and a `wasteType` from the Receipt's waste. Splitting
  Receipts (below) removes this, but if this work lands first, these records sit in the same
  collection.
  - **Temporary guard:** `GET` and `DELETE` treat `movementIds: []` as an unknown ID (404).
  - Remove the guard once undocumented Receipts stop creating Deliveries.
  - Don't try to make these Deliveries readable or cancellable here.
- **Don't decide what to cancel by checking whether the ID is a Movement ID.** In theory, the rule
  for cancelling is "this ID belongs to a Movement", not "this is hazardous". Once undocumented
  Receipts are gone, the two always mean the same thing, so check `wasteType` and leave it there.
- **A Movement in more than one non-hazardous Delivery.** Nothing stops the same non-hazardous
  Movement being delivered twice, in two batches. That's true today and stays true. Preventing it
  is a separate decision.

## No-gos

- **No `PUT` for Deliveries.** We decided not to support updating them. To correct a
  non-hazardous Delivery, cancel it and record it again.
- **No cancelling hazardous Deliveries.** The design doesn't allow it (see above). This is a known
  limitation; we haven't yet found a way to remove it.
- **No change to Receipts here.** Documented and undocumented Receipts are being split into
  separate collections and separate endpoints in other work, and undocumented Receipts will mint
  their own ID instead of creating an empty Delivery.
- **No compatibility for the old `deliveries[]` response.** Beta-3 is unreleased, so
  `POST /deliveries` changes in place.

## Open questions

- **Cancelling a hazardous Delivery.** The design blocks it. If the business needs to correct a
  hazardous Delivery, we'll need some other way, for example re-allowing a cancelled ID or adding
  a `PUT`.
- **Hazardous undocumented Receipts.** Hazardous waste normally reuses the Movement ID, but an
  undocumented Receipt has no Movement. For now we assume it gets a new ID; this belongs to the
  Receipts work.
