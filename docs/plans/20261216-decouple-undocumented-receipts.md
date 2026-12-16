# Pitch: decouple undocumented receipts from Deliveries

Ticket: DWTC-450 · Service: `waste-movement-api` · Version: `beta-3`

## Problem

An undocumented receipt (`POST /receipts`) is waste received with no Movement, Collection or
Delivery behind it. Today it is modelled as a documented receipt in disguise:

- `POST /receipts` mints a **Delivery ID**, writes an **empty Delivery** (`movementIds: []`,
  `wasteType` derived from the payload) to `beta-3-g6-deliveries`, and writes the Receipt to the
  shared `beta-3-g6-receipts` collection, keyed by that `deliveryId`.
- The two kinds share one set of `GET`/`PUT`/`DELETE` handlers (`routes/receipt-routes.js`),
  parameterised by a `ReceiptKind` object. `find-own-receipt.js` tells them apart only by whether the
  Delivery has Movements (`movementIds.length === 0`).
- The caller is handed a `deliveryId` (`201 { data: { deliveryId } }`, `/receipts/{deliveryId}`)
  for a Delivery that never happened.

The two kinds have diverged: different bodies, checks (`wasteReferenceDataChecks` on undocumented
only), responses, paths and journeys. Keeping them in one model costs us:

- **A fake entity.** Every Delivery reader has to remember empty Deliveries exist: the delivery
  schema, `findDeliveryMovementIds`, `findDeliverySummary`, `receiptJourney` and the journey logger
  all carry an "empty for undocumented" branch.
- **Kind detection by inference.** The kind of a Receipt is worked out from another collection's
  data, on every `GET`/`PUT`/`DELETE`.
- **Coupled change.** Each new difference between the kinds becomes another `ReceiptKind` option,
  so neither can change on its own.
- **A misleading contract.** Callers are told they hold a Delivery ID.

## Solution

Make the undocumented receipt its own entity, with its own ID, its own collection and its own CRUD.
The documented receipt goes back to meaning only "a Receipt recorded against a Delivery".

### Contract

|         | Before                                            | After                                                        |
| ------- | ------------------------------------------------- | ------------------------------------------------------------ |
| Record  | `POST /receipts` → `201 { data: { deliveryId } }` | `POST /receipts` → `201 { data: { undocumentedReceiptId } }` |
| Read    | `GET /receipts/{deliveryId}`                      | `GET /receipts/{undocumentedReceiptId}`                      |
| Correct | `PUT /receipts/{deliveryId}`                      | `PUT /receipts/{undocumentedReceiptId}`                      |
| Cancel  | `DELETE /receipts/{deliveryId}`                   | `DELETE /receipts/{undocumentedReceiptId}`                   |

The request bodies, the `x-reason` header, the validation and the `GET` response shape stay the
same. Only the ID's name and what it identifies change. This is a breaking change to the `beta-3`
contract, accepted because `beta-3` is not yet served to external callers.

New API schemas:

- `schemas/common/undocumented-receipt-id.schema.json`
- `schemas/receipt/undocumented-receipt-id-params.schema.json` (replaces the use of
  `delivery-id-params` on `/receipts/*`)
- `schemas/receipt/record-receipt-undocumented-response.schema.json` gets its own
  `{ undocumentedReceiptId }` shape, no longer a `$ref` to `record-receipt-response`
- `schemas/openapi.json`: path `/receipts/{deliveryId}` → `/receipts/{undocumentedReceiptId}`;
  examples updated

### ID

`common/http/waste-tracking.js` gains:

```js
export const createUndocumentedReceiptId = () => nextWasteTrackingId()
```

It uses the same waste-tracking-id-backend `/next` sequence as Movement and Delivery IDs, so an
undocumented receipt ID never collides with either. An ID that fails to mint is a `502`, as today.

### Storage

- `DATA_GENERATION` 6 → 7 (schema and index changes). The service starts on new, empty `g7`
  collections, the `g6` ones are left behind, and there is no migration (beta data is disposable).
- **New collection** `beta-3-g7-undocumented-receipts`:
  - `data/schemas/undocumented-receipt/undocumented-receipt.schema.json`: envelope (`_id`, `orgId`,
    `requestId`, `revision`, `createdAt`, `updatedAt`) + `undocumentedReceiptId`. No `deliveryId`,
    no `movementIds`, no `wasteType`.
  - `undocumented-receipt.indexes.json`:
    `[{ "name": "undocumentedReceiptId_1", "key": { "undocumentedReceiptId": 1 }, "unique": true }]`
  - `undocumented-receipt.examples.json`
  - The body is stored only on its request, as for every entity. `findCurrentRequest` is reused
    unchanged.
- **History**: `history.schema.json`'s `entityType` enum gains `"undocumented-receipt"`, so the
  regulator-facing history shows the two kinds apart.
- **`wasteType` is dropped** for undocumented receipts. Nothing reads it, and the waste items are on
  the stored request. This also closes the "PUT doesn't recompute `wasteType`" gap in
  `docs/decisions.md` by removing the field.

### Data access

New `data/undocumented-receipts.js` → `undocumentedReceiptData(store)`, with the same shape as
`receiptData` (duplicated on purpose, see "Rejected"):

- `findUndocumentedReceiptRecord(db, undocumentedReceiptId)`
- `createUndocumentedReceiptRecord(db, { undocumentedReceiptId, ...envelope }, options)`
- `updateUndocumentedReceiptRecord(db, current, { requestId, reason }, options)`, via
  `store.reviseOne`
- `cancelUndocumentedReceiptRecord(db, current, { requestId, reason }, options)`, via
  `store.removeOne`

Wiring in `versions/beta-3/index.js`:

```js
undocumentedReceipts: undocumentedReceiptData(
  store(
    'undocumented-receipts',
    'undocumented-receipt',
    dataSchemas['undocumented-receipt']
  )
)
```

It is added to the `syncDataSchemas` list too.

Removed:

- `deliveries.createUndocumentedDeliveryRecord`, and its imports of `isHazardous` and `WASTE_TYPE`
  from `data/deliveries.js` if nothing else uses them
- "Empty for an undocumented Receipt's Delivery" from the delivery schema descriptions and from the
  JSDoc of `findDeliveryMovementIds` and `findDeliverySummary`
- `POST /receipts` from the receipt data schema description

### Routes

Undocumented, in separate files:

| File                                         | Route                                      | Behaviour                                                                                                                                                                                |
| -------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `record-receipt-undocumented.js` (rewritten) | `POST /receipts`                           | Mints `createUndocumentedReceiptId()`, then writes the request and the undocumented receipt together in one `record()` transaction. No Delivery. Journey: `[{ undocumentedReceiptId }]`. |
| `get-receipt-undocumented.js`                | `GET /receipts/{undocumentedReceiptId}`    | Latest body from its current request, plus `meta`                                                                                                                                        |
| `update-receipt-undocumented.js`             | `PUT /receipts/{undocumentedReceiptId}`    | `x-reason`. Same payload checks as `POST`. Same hash: no new revision.                                                                                                                   |
| `cancel-receipt-undocumented.js`             | `DELETE /receipts/{undocumentedReceiptId}` | `x-reason`. No body. Removes it; request and history kept.                                                                                                                               |
| `find-own-undocumented-receipt.js`           | —                                          | Lookup shared by the three routes above                                                                                                                                                  |

The payload validation for `POST`/`PUT` (`receipt/receipt-undocumented` + `wasteReferenceDataChecks`

- `emptyIsNotProvided` + `notInFuture` on `receiptDateTime`) is defined once in the undocumented
  module and used by both.

`findOwnUndocumentedReceipt(version, db, { undocumentedReceiptId, orgId })`:

- Found and `orgId` matches → `{ undocumentedReceipt }`
- Missing, cancelled (removed), or another organisation's → `404 Undocumented receipt ID not
recognised: <id>`. It's the same message every time, so no one can learn which IDs exist. With no
  parent entity there is no separate "none recorded" message.

Documented (`/deliveries/{deliveryId}/receipt`):

- `receipt-routes.js` keeps only `getReceipt`, `updateReceipt` and `cancelReceipt`. The
  `ReceiptKind` typedef, `undocumented` flag, `lookupFor` and the `documented`/`undocumented` objects
  go.
- `find-own-receipt.js`: the `(movementIds.length === 0) !== undocumented` check goes.
  `receiptJourney` loses its `[{ deliveryId }]` fallback, since a Delivery always has Movements now.
- Its behaviour is otherwise unchanged.

Error handling, for the undocumented routes:

- `502`: the ID can't be minted (existing `nextWasteTrackingId` behaviour)
- `400`: payload, params or `x-reason` invalid (existing validators)
- `404`: as above
- `409`: `ConcurrentChangeError` on `PUT`/`DELETE` (existing `entityStore` behaviour)
- `500`: a duplicate `undocumentedReceiptId`. It can't happen in practice, because IDs are minted.
  `insertOnce` is not used, since there's no client key to find a resubmission by.

### Journey logging

`plugins/journey-logger.js` currently knows only `movementId` and `deliveryId`. It gains
`undocumentedReceiptId`:

- `entriesSetByHandler` keeps `undocumentedReceiptId` and treats an entry with only that ID as
  valid.
- The fallback for a request that failed before the handler (e.g. validation) reads
  `params.undocumentedReceiptId`.
- `describeIds` adds "undocumented receipt <id>".
- `logStep` maps it to `span.id` when there's no `deliveryId`.

## Rabbit holes

- **D-041 is a recorded, decided API design.** `digital-waste-tracking-api-docs/docs/collections/decisions.md`
  D-041 says "the server creates an empty Delivery… returns the new Delivery ID in
  `data.deliveryId`", and D-012 says a receipt has no ID of its own. This change reverses both. The
  pitch depends on D-041 being superseded (or a new D-0xx recorded), and on D-012 being qualified
  for undocumented receipts, in the same change set or before it. Lines 200, 206, 694, 821, 964 and
  967 there also mention the empty Delivery or `/receipts/{deliveryId}`.
- **The DWTC-140/142 acceptance scenario** ("Delivery ID not provided but a reason is given → a
  Delivery ID is provided", in `scenarios/beta-1/receipt/creating-a-receipt.md`) is cited as met by
  D-041. For beta-3 it becomes "→ an undocumented receipt ID is provided". This needs the business
  owner of that scenario to agree to it. It is not purely a technical rename.
- **Published copies of the beta-3 schemas.** `digital-waste-tracking-api-docs` and
  `digital-waste-tracking-api-site` each hold copies of the beta-3 `openapi.json`, the
  `receipt-undocumented` schemas and `delivery-id-params.schema.json` under
  `docs/event-model/schemas/beta-3/`, and `openapi-beta-3.yaml`/`index.md`. They must be re-synced
  from this repo, or the published docs will advertise `/receipts/{deliveryId}`.
- **`/deliveries/{deliveryId}` 404 for empty Deliveries** (D-014, D-041: "returns its own `404`
  type, pointing to `/receipts/{deliveryId}`"). Once empty Deliveries stop existing, that special
  404 type has nothing to point at. If it's implemented anywhere for beta-3, it goes. If it's only in
  the design doc, the design doc drops it.
- **The journey logger is shared, not versioned.** Adding `undocumentedReceiptId` to `common` is
  fine while beta-3 is the only version. Don't generalise it into an arbitrary ID map.

## No-gos

- **No idempotency key for `POST /receipts`.** A resubmission still records a second undocumented
  receipt, as now, and as `POST /movements` and `POST /deliveries` do. The "Risk accepted" note in
  `docs/decisions.md` is reworded from "mints a new Delivery ID" to "mints a new undocumented
  receipt ID".
- **No `wasteType` on undocumented receipts**, and no recompute on `PUT`.
- **No migration** of `g6` data. The generation bump starts clean.
- **No shared CRUD abstraction** across Collections and both Receipt kinds.
- **No change to `waste-movement-external-api`.** It proxies `/beta-3/*` unchanged. Only the
  published docs above change.
- **No change to `waste-movement-backend`** (beta-1/beta-2 keep their empty-Delivery behaviour).

## Rejected

- **Keep the shared `ReceiptKind` routes, separate only the storage.** It's the smallest diff, but
  it keeps the coupling this pitch removes, and every future difference becomes another `kind.*`
  option.
- **A generic `entityRoutes` factory** for Collections and both Receipt kinds. It's DRY, but it's
  the opposite of decoupling.
- **Keep the wire name `deliveryId`.** No contract change, but it keeps telling callers they hold a
  Delivery.
- **`receiptId` / generic `id`.** `receiptId` blurs the line with documented receipts, which are
  addressed by `deliveryId`, and `id` doesn't match the API's named IDs.
- **Reuse `entityType: "receipt"` in history.** It would hide the kind from the history reader, who
  would then need the request path to tell them apart.

## Tests

Vitest, against the real in-memory MongoDB, as now.

- `data/undocumented-receipts.test.js`: create, find, revise (with `ConcurrentChangeError`), remove,
  history entries with `entityType: "undocumented-receipt"`, and a unique index violation.
- Route tests for the four undocumented routes:
  - `POST` asserts `undocumentedReceiptId` in the `201`, **no document written to deliveries**, and
    the request and receipt written together (a failure in either writes neither).
  - `GET`/`PUT`/`DELETE`: own, another org's, unknown, cancelled (each 404 with an identical
    message), unchanged `PUT` (no revision), `409` on concurrent change.
- Documented routes: remove the cross-kind tests that relied on `movementIds: []`. Keep one
  regression test each way: an `undocumentedReceiptId` at `/deliveries/{id}/receipt` is a 404, and a
  `deliveryId` at `/receipts/{id}` is a 404.
- `journey-logger.test.js`: `undocumentedReceiptId` from the handler and from params, and the
  `span.id` mapping.
- `waste-tracking.test.js`: `createUndocumentedReceiptId`.
- Schema tests and `conventions.test.js` pass on the new and changed schemas and their
  `examples.json`. `openapi.test.js` validates the renamed path.
- Integration: update `test/integration/expected-routes.js`, `route-coverage.test.js` and
  `versions/beta-3/tests/endpoints.test.js` for the new param name. `deliveries.test.js` loses its
  `createUndocumentedDeliveryRecord` cases.

## Docs in this repo

- `docs/decisions.md`:
  - Rewrite "A Receipt is changed by `PUT` and `DELETE`, at its kind's own path…" as two kinds with
    separate collections, IDs and CRUD, with the duplication deliberate. Move "one set of routes so
    they don't drift" to **Rejected**, because the kinds have diverged.
  - "Documents created as a direct result of a request": drop the empty Delivery.
  - "Marking by-products": drop the empty-Delivery rejection, as there is no by-product any more.
  - "Risk accepted": reworded as above.
  - "Not done" on `wasteType`: remove.
- `README.md`: the layout notes and anything describing `POST /receipts` creating a Delivery.
- `src/versions/beta-3/data/schemas/README.md` and `history/README.md`: the new collection and
  `entityType`.
