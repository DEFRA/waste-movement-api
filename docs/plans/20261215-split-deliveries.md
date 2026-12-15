# Pitch: one Delivery per request

Split `POST /deliveries` into a hazardous and a non-hazardous endpoint, so every request records
exactly one Delivery, and add `GET` and `DELETE` for a Delivery by its ID.

## Problem

`POST /deliveries` (beta-3) takes any mix of Movement IDs and quietly turns them into several
Deliveries:

- **one** Delivery, with a freshly minted ID, for all the non-hazardous Movements, and
- **one Delivery per hazardous Movement**, whose Delivery ID _is_ its Movement ID.

So a single request returns a `deliveries[]` array of unpredictable length, and the caller only
learns how its Movements were grouped from the response:

```json
// POST /deliveries  { "movementIds": ["25HRA0B2", "25HRZ9X7", "25HRA0B3"], ... }
{
  "data": {
    "deliveries": [
      {
        "deliveryId": "25KMT4Z9",
        "movementIds": ["25HRA0B2", "25HRA0B3"],
        "wasteType": "NON_HAZARDOUS"
      },
      {
        "deliveryId": "25HRZ9X7",
        "movementIds": ["25HRZ9X7"],
        "wasteType": "HAZARDOUS"
      }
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

## Solution

### Two ways in, one Delivery out

| Endpoint                                    | For                                     | Delivery ID     |
| ------------------------------------------- | --------------------------------------- | --------------- |
| `POST /deliveries`                          | one or more **non-hazardous** Movements | minted          |
| `POST /movements/{movementId}/haz-delivery` | one **hazardous** Movement              | the Movement ID |
| `GET /deliveries/{deliveryId}`              | either kind                             | —               |
| `DELETE /deliveries/{deliveryId}`           | non-hazardous only                      | —               |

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
- A non-hazardous Movement can be in more than one Delivery: delivering it again, in another
  batch, is allowed.

### `POST /movements/{movementId}/haz-delivery` (hazardous)

- The body is the same as above, without `movementIds`. The Movement is in the path.
- **A non-hazardous Movement is rejected: 400** `Movement 25HRA0B2 is not hazardous; record it with POST /deliveries`.
- It stores `deliveryId = movementId`, `movementIds: [movementId]`, `wasteType: HAZARDOUS`.
- Repeats go through `insertOnce`, as for Collection. Sending **the same request again** succeeds
  without storing anything, so a caller can safely retry after a timeout. A **different second
  Delivery** for the Movement returns **409**, whichever organisation sends it. Its `findStored`
  is a new `findDeliveryRecord(db, deliveryId)` that looks the Delivery up by ID alone, as
  `findCollectionRecord` does by Movement ID.

### Checks on the Movements, for both `POST`s

Any organisation can record a Delivery of a Movement, not only its creator, as for a Collection
(DWTC-452). So the `POST`s don't use `find-own-movement.js`, which refuses another organisation's
Movement. They check only that each Movement exists:

- An unknown Movement:
  - `POST /deliveries` returns **400**, as today, naming every unknown one:
    `Movement ID(s) not recognised: 25HRA0B2, 25HRA0B3`. The IDs are in the body.
  - `haz-delivery` returns **404** `Movement ID not recognised: 25HRA0B2`, as the other routes with
    the Movement ID in the path do.
- Another organisation's Movement is accepted.
- A cancelled Movement is refused only by `haz-delivery`, with **410**, because its Delivery would
  take the cancelled Movement's ID. `POST /deliveries` accepts a cancelled Movement, as the
  Collection route and DWTC-322 do.

The checks run in this order, and the first that fails decides the response:

- **`POST /deliveries`:** an unknown Movement (400), then a hazardous one (400). So a request with
  both gets the unknown-Movement 400.
- **`haz-delivery`:** an unknown Movement (404), then a cancelled one (410), then a non-hazardous
  one (400), then `insertOnce` (a resubmission, or 409). So a cancelled non-hazardous Movement is
  a 410.

### `GET /deliveries/{deliveryId}`

This route already exists (DWTC-451). It changes in two ways:

- `data` still holds the body of the request that recorded the Delivery (found with
  `findCurrentRequest`), with `movementIds`. It **adds** the other fields the caller didn't send:
  `deliveryId` and `wasteType`. `meta` is the usual `event-meta`.
- A cancelled Delivery **now returns 410**, as for Movements.

As today, an unknown ID, or another organisation's Delivery, returns 404
`Delivery ID not recognised: 25KMT4Z9`. `DELETE` returns the same 404.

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
  decided against. The ownership check runs first, so another organisation's Delivery is still a 404.
- **It decides from the stored Delivery.** It loads the record with `findOwnDeliveryRecord`, as
  `GET` does, and goes by its `wasteType`. It doesn't compare the Delivery ID with a Movement ID.
  In order: no record is a 404, `isCancelled` is a 410, `wasteType: HAZARDOUS` is a 409, and
  anything else is cancelled.

### Receipts are unaffected

A Receipt depends only on its `deliveryId` existing, not on the Delivery's state. Cancelling a
Delivery leaves its Receipt alone, and a Receipt can still be recorded against a cancelled
Delivery. This already works, because the Receipt routes' Delivery lookup ignores
`isCancelled`. `findDeliveryRecord`, which replaces it (see Data), ignores it too. A test pins it
so it can't be broken by accident.

### Movement details leaves out cancelled Deliveries

`GET /info/movement-details/{movementId}` lists the Deliveries a Movement was in, through
`findMovementDeliveries` (`movement-journey.js`). A cancelled Delivery isn't shown there:
`findMovementDeliveries` skips records with `isCancelled: true`. Its Receipt isn't shown either,
because the Receipts listed are found by the IDs of the Deliveries listed.

### Data

- **`deliveryId` is already unique** (DWTC-454 added the unique index in
  `data/schemas/delivery/delivery.indexes.json`). It backs the hazardous 409 at the database, so a
  second record can't be written even under a race. What's left to tidy:
  - **One reader for a Delivery by its ID.** A new `findDeliveryRecord(db, deliveryId)` returns
    the record, or `null`, whichever organisation recorded it and whether or not it's cancelled.
    It replaces `findDeliveryMovementIds` and `findDeliverySummary`, which are removed. They
    merged every record with the ID, as if there could be several. Their callers read the record's
    fields instead:
    - `record-receipt.js` (the Delivery exists, and its `movementIds`)
    - `receipt-routes.js` and `journey-logger.js`, through the routes'
      `app.findDeliveryMovementIds` setting, which becomes
      `(db, id) => findDeliveryRecord(db, id).then((d) => d?.movementIds ?? null)`.
      The plugin's contract doesn't change.
    - `find-own-receipt.js`: `delivery.orgIds.includes(orgId)` becomes
      `delivery.orgId === orgId`.
    - `haz-delivery`'s `insertOnce`, as its `findStored`.
  - The NOTE on `createDeliveryRecords` is rewritten for one record. A non-hazardous Movement in
    a second Delivery still gets a second record. A hazardous Movement's repeat is now handled by
    `insertOnce` (a resubmission or a 409), not by aborting a mixed request.
- `createDeliveryRecords(groupings[])` becomes `createDeliveryRecord(one)`, with the same envelope
  (`orgId`, `requestId`) and `isCancelled: false`.
- New: `cancelDeliveryRecord`.
- `findMovementDeliveries` skips cancelled Deliveries (see Movement details).
- **The Delivery data schema gains `isCancelled`** (boolean, required), as the Movement data
  schema has it. The data schema has `additionalProperties: false`, so without it the cancel
  would fail validation. (`movementIds` can't get a `minItems`: the data schemas allow only the
  keywords MongoDB's `$jsonSchema` needs. The request schemas enforce at least one.)
- Both are schema changes, so **`DATA_GENERATION` goes from 7 to 8** in `data/generation.js`. The
  service starts on new, empty `beta-3-g8-*` collections. There's no migration, since beta data
  is disposable.

### Schemas (`schemas/`)

These are already in this PR; the routes are implemented to them.

| File                                | Change                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `delivery/record-delivery-request`  | for non-hazardous Movements only; `deliveryDateTime` refs the new common schema      |
| `delivery/haz-delivery`             | **new**: the same body without `movementIds`                                         |
| `delivery/record-delivery-response` | `data: { deliveryId }`, used by both `POST`s                                         |
| `delivery/get-delivery-response`    | `data` gains `deliveryId` and `wasteType` next to the request body and `movementIds` |
| `delivery/delivery-item`            | **deleted**, along with the `mixedWasteTypes` examples                               |
| `common/delivery-date-time`         | **new**: shared by both request schemas                                              |
| `collection/movement-id-params`     | description only: also used by `haz-delivery`                                        |
| `receipt/delivery-id-params`        | description only: also returned by `haz-delivery`                                    |

The request schemas write out their fields rather than sharing a `delivery-details` schema.
`openapi.json` has the new `haz-delivery` and `DELETE` operations and the changed `POST` and
`GET`. Every schema keeps a test beside it, as the schemas README requires.

### Journey

- Both `POST`s keep `delivery-recorded`, with one journey entry `{ movementId, deliveryId }` per
  Movement.
- `DELETE` adds `delivery-cancelled`, also with one entry per Movement. The journey logger only
  finds a Delivery's Movements through the route's `app.findDeliveryMovementIds` setting, so the
  `DELETE` route sets it as the Receipt routes do (see Data). The handler also sets `journey` once
  it has loaded the Delivery. Without the setting, a request refused before that, e.g. a 409,
  logs only `{ deliveryId }`.

### Docs and route lists

- **Route lists:** add `POST /beta-3/movements/{movementId}/haz-delivery` and
  `DELETE /beta-3/deliveries/{deliveryId}` to `test/integration/expected-routes.js` and to
  `src/plugins/router.test.js` (the routes, and the paths that are a 401 without auth).
- **README:**
  - The route table: `POST /deliveries` becomes "Record a Delivery of non-hazardous Movements",
    and the two new routes are added.
  - "`deliveryId` isn't [unique], since a resubmitted hazardous Movement has a delivery record per
    submission" is already wrong since DWTC-454. `deliveryId` is unique, and a hazardous Delivery
    is recorded once, as a Collection is: the same request again is a 201, a different one a 409.
  - The duplicate-key 500 for "recording deliveries" stays for `POST /deliveries`'s minted ID
    only.
  - The paragraph on `GET /deliveries/{deliveryId}`: drop "`movementIds` narrowed … as one
    request can record several" and "the latest is returned". Add `deliveryId`, `wasteType`, the
    410, and the `DELETE`.
- **`docs/decisions.md`:**
  - Drop or rewrite each statement that one `POST /deliveries` records several Deliveries, or
    that a hazardous Delivery ID repeats ("No copies", "`_id` is internal", "Documents created as
    a direct result of a request", and the minted-IDs and history notes).
  - The duplicate-key 500 for `POST /deliveries` stays, for its minted ID.
  - The section "A Movement is collected once and a Delivery received once; a different second
    one is a 409" also covers a hazardous Delivery.
  - Record the two decisions made here: a hazardous Delivery can't be cancelled, and any
    organisation can deliver a Movement.

### Tests

- **`POST /deliveries`:**
  - a batch of non-hazardous Movements returns one `deliveryId`
  - a batch with a hazardous Movement returns 400
  - an unknown Movement returns 400
  - a batch with an unknown and a hazardous Movement returns the unknown-Movement 400
  - another organisation's Movement can be delivered (201)
  - a cancelled Movement can be delivered (201)
- **`POST /movements/{id}/haz-delivery`:**
  - returns 201 with `deliveryId === movementId`
  - the same request again succeeds without storing anything
  - a different second request returns 409
  - the same request from another organisation returns 409
  - a non-hazardous Movement is rejected with 400
  - an unknown Movement returns 404
  - another organisation's Movement can be delivered (201)
  - a cancelled Movement returns 410, even when it's non-hazardous
- **`GET`:**
  - either kind returns 200 with `movementIds` and `wasteType`
  - another organisation's Delivery returns 404
  - a cancelled Delivery returns 410
- **`DELETE`:**
  - a non-hazardous Delivery returns 204, after which `GET` returns 410
  - a second `DELETE` returns 410
  - a hazardous Delivery returns 409
  - a missing `x-reason` returns 400
  - the journey logs `delivery-cancelled` once per Movement, for a 204 and for a 409
- **Receipt:** one can still be recorded against a cancelled Delivery.
- **Movement details:** a cancelled Delivery, and its Receipt, are left out of the Movement's
  `deliveries`.
- **Data:**
  - a duplicate `deliveryId` is a duplicate-key error
  - `findDeliveryRecord` returns the record whichever organisation recorded it, and when it's
    cancelled, and returns `null` for an unknown ID
  - the tests that call or spy on `findDeliveryMovementIds` and `findDeliverySummary`
    (`deliveries.test.js`, `record-receipt.test.js`, `cancel-receipt.test.js`) move to
    `findDeliveryRecord`. `journey-logger.test.js` mocks the route setting, so it doesn't change.

## No-gos

- **No `PUT` for Deliveries.** We decided not to support updating them. To correct a
  non-hazardous Delivery, cancel it and record it again.
- **No cancelling hazardous Deliveries.** A hazardous Delivery can't be cancelled, by design (see
  above): `DELETE` returns 409.
- **No change to Receipts here.** This work handles only the Delivery event. The Receipt routes
  only switch to `findDeliveryRecord` to read a Delivery (see Data); what they do doesn't change.
  An undocumented Receipt has no Delivery: `POST /receipts` mints its own `undocumentedReceiptId`
  (DWTC-454).
- **No compatibility for the old `deliveries[]` response.** Beta-3 is unreleased, so
  `POST /deliveries` changes in place.
