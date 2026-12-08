# Design Decisions

Why the schema looks the way it does. Each choice is written up with its trade-off. The SQL itself lives in [`migrations/`](../migrations).

---

## 1. The principle: invariants in the database, policy in the code

**An invariant** is something that must be true no matter how a row gets written: "quantity is positive", "an event belongs to an existing order". These go in the **database**, because the API is not the only writer:

- the seed script, one-off scripts, and future services or workers;
- **a person running a manual SQL fix during an incident**, the most common way bad data gets in;
- **two API requests at the same time.** Code that checks "does this external_order_id exist?" and then inserts has a race condition: both requests can pass the check before either inserts. Only a `UNIQUE` constraint closes that gap.
- **a bug** that skips validation.

**A policy** is a business rule that may change, or needs a friendly message: "max 10,000 units per line", "ship_to_state must be a real US state", "TX routes to DAL". These go in the **code** (Zod schemas, domain functions), where they are easy to change and test.

Many rules are enforced **in both places**: the code validates first, to return a clear `400` with field details; the database is the last line of defence.

**The general cost of putting rules in the database:**

| Cost                                        | How we handle it                                                                                                                                                                                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DB errors are not user-friendly             | Every constraint has an explicit name. Phase 4 maps names to API errors, e.g. `orders_external_order_id_key` → `409 DUPLICATE_ORDER`                                                                                |
| Rules exist twice (Zod + SQL) and can drift | Tests at both levels: API tests (Phase 4–5) and DB-level tests in `test/integration/schema.test.ts`, which assert the exact constraint that fired                                                                   |
| Changing a rule needs a migration           | That's the point for invariants. Note: adding a CHECK to a big existing table scans every row while holding a lock; in production you'd add it `NOT VALID` and `VALIDATE` it separately, which takes a lighter lock |

---

## 2. General conventions

| Choice                                                                          | Why                                                                                                                                                                                                                                                                      | Trade-off                                                                                                                                                                          |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Every constraint has an explicit name** (`order_items_quantity_positive`)     | Error messages and tests say exactly which rule broke; the API can map names to error codes                                                                                                                                                                              | A bit more typing in migrations                                                                                                                                                    |
| **`text` + CHECK** instead of `char(2)` / `varchar(n)`                          | `char(n)` pads with spaces (`'T'` is stored as `'T '`), which causes subtle comparison bugs. In Postgres, `text` and `varchar` perform the same; a CHECK states the real rule (`^[A-Z]{2}$`), not just a length. _(The plan sketch used `char(2)`; changed in Phase 2.)_ | None in practice                                                                                                                                                                   |
| **`uuid` for `orders.id`** (`gen_random_uuid()`)                                | Order IDs appear in URLs. Random UUIDs can't be guessed or counted (`/orders/1`, `/orders/2`…), and can be generated anywhere without coordination                                                                                                                       | 16 bytes vs 4–8; random values insert all over the B-tree index (more page splits). PG 18 adds `uuidv7()` (time-ordered), which fixes this. We're on PG 16 and the volume is small |
| **`GENERATED ALWAYS AS IDENTITY`** for internal ids (warehouses, items, events) | SQL-standard replacement for `serial`; `ALWAYS` rejects hand-written ids, so the sequence can't drift out of sync                                                                                                                                                        | Seeding with fixed ids would need `OVERRIDING SYSTEM VALUE`. We look rows up by `code` / `external_order_id` instead                                                               |
| **`timestamptz`**, never `timestamp`                                            | Stores an absolute moment (internally UTC). `timestamp` has no time zone and silently mixes up local times                                                                                                                                                               | Display depends on the session time zone (psql in Docker shows UTC). The API will always return ISO-8601 with `Z`                                                                  |

---

## 3. Order status: a `DOMAIN`, not an `ENUM` or a lookup table

```sql
CREATE DOMAIN order_status AS text
  CONSTRAINT order_status_valid CHECK (VALUE IN ('created', ..., 'cancelled'));
```

Used by `orders.status`, `order_events.from_status` and `order_events.to_status`: **one** list, three columns.

| Option                      | For                                                                                             | Against                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **DOMAIN + CHECK** (chosen) | One definition; values are plain text (easy in `pg` and JSON); list changes with `ALTER DOMAIN` | Changing the list still needs a migration                                                                                               |
| `ENUM`                      | Compact (4 bytes), self-documenting                                                             | Values can be added but **not removed or renamed** without recreating the type; `ALTER TYPE ... ADD VALUE` has transaction restrictions |
| Lookup table + FK           | Can hold extra data per status (label, sort order)                                              | A join for display, and nothing we need it for yet                                                                                      |

**Why the database and not only code:** a typo in a manual fix (`UPDATE orders SET status = 'shiped'`) would create an order that no API endpoint can handle. The domain rejects it. _Tested: "rejects a status outside the allowed list"._

---

## 4. Constraints, table by table

**Why each rule is in the database**, and what it costs. Each one is tested in [`test/integration/schema.test.ts`](../test/integration/schema.test.ts).

### `warehouses`

| Constraint                                | Rule                       | Why in the DB, not only code                                                                 | Trade-off                                                    |
| ----------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `warehouses_code_key` (UNIQUE)            | one row per code           | Routing returns a code (`DAL`) and looks up the id; two `DAL` rows would make that ambiguous | None                                                         |
| `warehouses_code_format`, `_state_format` | `^[A-Z]{3}$`, `^[A-Z]{2}$` | Codes appear in API filters (`?warehouse=DAL`); lowercase copies would silently not match    | A non-US warehouse would need a migration (that's the point) |

### `orders`

| Constraint                                                 | Rule                       | Why in the DB, not only code                                                                                                                               | Trade-off                                                                                                |
| ---------------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `orders_external_order_id_key` (UNIQUE)                    | one order per external ID  | **Race condition:** two simultaneous `POST /orders` with the same ID can both pass a "does it exist?" check in code. Only the unique index serializes them | The API must catch error `23505` and turn it into `409`, not a `500`                                     |
| `orders_ship_to_state_format`                              | `^[A-Z]{2}$`               | Routing compares exact strings; `'tx'` would silently route to OHI instead of DAL                                                                          | The DB checks **format only**. "Is it a real state?" is policy, checked in Zod against the US state list |
| `orders_customer_name_length`, `_external_order_id_length` | not blank, bounded length  | Blank names break the warehouse's packing slips; unbounded text is a storage and abuse risk                                                                | Limits are duplicated in Zod; tests keep them aligned                                                    |
| `orders_updated_after_created`                             | `updated_at >= created_at` | Cheap sanity check that catches bad back-dated imports                                                                                                     | None                                                                                                     |
| status via `order_status_valid`                            | allowed list               | See section 3                                                                                                                                              | See section 3                                                                                            |

### `order_items`

| Constraint                              | Rule                                    | Why in the DB, not only code                                                                                                                   | Trade-off                                                                                                |
| --------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `order_items_quantity_positive`         | `quantity > 0`                          | A zero or negative line would make pickers pick nothing or "un-pick" stock, which corrupts inventory downstream                                | The **upper** limit (max per line) is policy and lives in Zod only, so it can change without a migration |
| `order_items_order_id_sku_key` (UNIQUE) | one line per SKU per order              | Two lines for the same SKU make "how many of X?" ambiguous for picking. The API returns a clear `400` first (decision 4); this is the backstop | Clients must merge quantities themselves. Deliberate: it's simpler for the warehouse                     |
| `order_items_sku_format`                | uppercase `^[A-Z0-9][A-Z0-9._-]{0,63}$` | Without it, `tee-blk-m` and `TEE-BLK-M` would be two different SKUs and slip past the unique constraint                                        | The API will upper-case input before validating. A client with lowercase SKUs gets them normalized       |
| `order_items_order_id_fkey`             | item → existing order                   | An orphan item can't be shipped or explained                                                                                                   | See section 5 for `ON DELETE`                                                                            |

### `order_events`

| Constraint                                                  | Rule                                                           | Why in the DB, not only code                                                                                                                      | Trade-off                                                                                                                                                        |
| ----------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `order_events_initial_event`                                | `from_status IS NULL` **exactly when** `to_status = 'created'` | The audit trail must be trustworthy even after manual fixes: no "NULL → shipped" events from nowhere, and nothing ever goes back _into_ `created` | Written as one boolean equation, which is compact but needs a comment to read                                                                                    |
| `order_events_one_initial_event_per_order` (partial UNIQUE) | at most one `NULL → created` per order                         | A CHECK sees one row at a time and can't count rows; a **partial unique index** (`WHERE from_status IS NULL`) can                                 | It ensures _at most one_ initial event, not that it's the _first_ by id. That is guaranteed by the app writing it in the same transaction that creates the order |
| `order_events_status_changes`                               | `from_status IS DISTINCT FROM to_status`                       | An event that changes nothing is noise in an audit trail                                                                                          | None                                                                                                                                                             |
| `order_events_note_length`                                  | `<= 500` chars                                                 | Bounded storage                                                                                                                                   | Duplicated in Zod                                                                                                                                                |

### `idempotency_keys`

| Constraint                               | Rule                                   | Why in the DB, not only code                                                                                                 | Trade-off                                                                                               |
| ---------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `idempotency_keys_pkey`                  | one row per key                        | **This is the whole mechanism:** concurrent requests with the same key block on this index until the first commits (Phase 4) | Keys are global, not per-client. Fine with one API client; multi-tenant would key on `(client_id, key)` |
| `idempotency_keys_response_complete`     | status and body both set, or both NULL | A half-written response would be replayed as garbage                                                                         | None                                                                                                    |
| `idempotency_keys_request_hash_format`   | 64 lowercase hex chars                 | Comparing a SHA-256 to a different format would never match, so the replay detection would silently stop working             | Ties the table to SHA-256; changing the hash needs a migration                                          |
| `idempotency_keys_response_status_range` | 100–599                                | Cheap sanity check                                                                                                           | None                                                                                                    |

---

## 5. Foreign keys: explicit `ON DELETE` for each

| Foreign key                        | `ON DELETE`  | Why                                                                                                                                                                                             |
| ---------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orders.warehouse_id → warehouses` | **RESTRICT** | Deleting a warehouse must never delete or orphan orders. To close a warehouse, reassign or archive its orders first. That is a deliberate business process, not a side effect                   |
| `order_events.order_id → orders`   | **RESTRICT** | **An audit trail must never disappear as a side effect.** Since every order has a `created` event, this makes orders undeletable by accident: `DELETE FROM orders` fails loudly                 |
| `order_items.order_id → orders`    | **CASCADE**  | Items are _part of_ the order and mean nothing alone. In practice the cascade only runs during a deliberate purge (e.g. a data-deletion request), after the events have been removed explicitly |

**RESTRICT vs the default `NO ACTION`:** both block the delete. `NO ACTION` checks at the end of the statement (and can be deferred to commit); `RESTRICT` checks immediately and can't be deferred. We write `RESTRICT` to make the intent explicit.

**Changed from the plan:** `PLAN.md` said "no `ON DELETE CASCADE`". Its goal, "deleting an order with history fails loudly", still holds through the events FK. _Tested: three tests in "ON DELETE behavior"._

**Trade-off:** foreign keys cost a lookup on every insert and an index on the child column (we have them: `order_items (order_id, sku)`, `order_events (order_id, id)`, `orders (warehouse_id, …)`). Without the child index, every `DELETE` on the parent would scan the child table.

---

## 6. `updated_at`: a trigger, not application code

```sql
CREATE TRIGGER orders_set_updated_at BEFORE UPDATE ON orders
  FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION set_updated_at();
```

**Why the database:** the requirement is "maintained correctly". An application-side `SET updated_at = now()` is only correct for queries that remember to include it. A manual fix (`UPDATE orders SET status = 'packed' ...`) would leave `updated_at` stale, and anything relying on it (sync jobs, "recently changed" reports, cache invalidation) would miss the change. The trigger also **overrides** a hand-written stale value.

`WHEN (OLD.* IS DISTINCT FROM NEW.*)`: an update that changes nothing doesn't bump the timestamp.

**Trade-offs:**

- **Hidden logic:** reading the app code, you won't see where `updated_at` changes. Mitigated by comments in the migration and in this file.
- **`now()` is the transaction start time.** A transition's order update and its event insert get the **same** timestamp, which is consistent. But two changes inside one transaction can't be ordered by time. Events are ordered by `id` for that reason.
- Back-dating `updated_at` via UPDATE is impossible. This bit our own test (see AI_WORKFLOW.md, Phase 2); test fixtures must set it at INSERT time.

_Changed from the plan, which said "set by the application". Tested: three trigger tests, plus a check that dropping the trigger makes them fail._

---

## 7. Indexes

| Index                                                                  | Serves                                                         |
| ---------------------------------------------------------------------- | -------------------------------------------------------------- |
| `orders_created_at_id_idx (created_at, id)`                            | `GET /orders` with no filter: newest first + cursor            |
| `orders_status_created_at_id_idx (status, created_at, id)`             | `GET /orders?status=…`                                         |
| `orders_warehouse_id_created_at_id_idx (warehouse_id, created_at, id)` | `GET /orders?warehouse=…`; also the index for the warehouse FK |
| `order_items_order_id_sku_key` (unique)                                | items of one order; the duplicate-SKU rule                     |
| `order_events_order_id_id_idx (order_id, id)`                          | event history of one order, in order; the events FK            |
| `order_events_one_initial_event_per_order` (partial)                   | the one-initial-event rule (only indexes ~1 row per order)     |

**Why `(filter, created_at, id)`:** the equality column comes first, then the sort columns. Postgres can jump to `status = 'shipped'`, walk the matching entries already sorted by `(created_at, id)`, and apply the cursor condition `(created_at, id) < ($1, $2)` **inside** the index. It reads exactly `limit` rows no matter how deep the page.

**Why ascending even though we sort `DESC`:** a B-tree can be read backwards. Verified with `EXPLAIN`: `Index Only Scan Backward using orders_status_created_at_id_idx`, with the cursor condition in `Index Cond`.

**Why `id` in every index:** `created_at` is not unique (a whole seed batch or transaction shares `now()`), so pagination needs a tie-breaker, and the index must contain it.

**Trade-offs:**

- Every index slows down writes a little and uses disk; three indexes on `orders` is reasonable for a read-heavy list endpoint.
- **Combined `status` + `warehouse` filter:** no dedicated index. Postgres uses one of the two and filters the rest. Fine at this scale; add `(warehouse_id, status, created_at, id)` if that query becomes hot.
- With 20 seeded rows the planner often prefers a sequential scan, which is correct for tiny tables. The plans above were checked with `enable_seqscan = off` to prove the indexes _can_ serve the queries; re-check with realistic volumes.

---

## 8. What is deliberately NOT enforced in the database

| Rule                                                                                | Where it lives                    | Why not in the DB                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Which transitions are allowed** (`picked → packed` yes, `shipped → cancelled` no) | `src/domain` (Phase 3)            | A CHECK listing all 9 valid `(from, to)` pairs is possible, but it would be a **second copy of the state machine** that must change in lockstep with the code. We keep one source of truth, unit-tested pair by pair, and the DB guards the cheap structural rules (valid statuses, the initial event, no no-op events) |
| `orders.status` equals the latest event's `to_status`                               | App, in one transaction (Phase 4) | Needs a trigger that reads other rows; more hidden logic. The transaction guarantees it for API writes, and the seed test checks it                                                                                                                                                                                     |
| `ship_to_state` is a real US state                                                  | Zod (Phase 4)                     | A 51-value list is policy (territories? APO/FPO military addresses?), easier to change in code. The DB checks the format                                                                                                                                                                                                |
| Max quantity per line                                                               | Zod                               | Business policy that may change                                                                                                                                                                                                                                                                                         |
| Warehouse routing                                                                   | `src/domain` (Phase 3)            | A business rule that changes when warehouses open or close; it belongs in a tested function                                                                                                                                                                                                                             |
| Idempotency key expiry                                                              | Future work                       | Would be a scheduled `DELETE ... WHERE created_at < now() - interval '24 hours'` (then add an index on `created_at`)                                                                                                                                                                                                    |

---

## 9. Migrations and seed

- **Plain SQL files** (`node-pg-migrate`, `-- Up Migration` / `-- Down Migration`), so the schema is readable without knowing a migration DSL.
- **All pending migrations run in one transaction** (`singleTransaction: true`). Postgres DDL is transactional, so a failing migration leaves **nothing** half-applied. _Verified: 5 good migrations + 1 broken one → zero tables afterwards._
- `checkOrder: true` refuses a migration file older than one already applied (usually a merge mistake). The runner also takes a Postgres **advisory lock**, so two deploys can't migrate at once.
- **Down migrations are tested on every test run** (`test/integration/migrations.test.ts`), because the day you need a rollback is the wrong day to find out it's broken.
- **Seed** runs in one transaction and is **idempotent**: warehouses are upserted by `code`, orders use `ON CONFLICT (external_order_id) DO NOTHING`, and items and events are only written for newly inserted orders. _Verified: second run inserts 0; row counts unchanged._ Trade-off: editing an existing seed order's data won't update it; reset with `migrate -- down --all && migrate && seed`.

---

## 10. Domain logic (Phase 3)

| Choice                                                                         | Why                                                                                                                                                                       | Trade-off                                                                                                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **State machine as a frozen lookup table**, not `if`/`switch` chains           | The whole rule is visible in 7 lines; `Record<OrderStatus, …>` makes a missing status a compile error; frozen so callers can't change the rules at runtime                | Transitions with conditions ("cancel only if unpaid") would need functions, not a table. Not needed yet                                        |
| **`InvalidTransitionError` (domain) instead of an HTTP error**                 | The domain stays independent of HTTP and testable without a server; the API maps it to `409` in one place                                                                 | One extra mapping step in the API layer                                                                                                        |
| **`routeWarehouse` throws on unknown states** instead of falling back to OHI   | "Everything else → OHI" means every _other US state_, not every string. Routing `'ZZ'` or `'Texas'` to Ohio would hide a validation bug and ship from the wrong warehouse | Callers must validate (Zod does, in Phase 4) or handle `UnknownStateError`                                                                     |
| **Routing normalizes input** (`' tx '` → `TX`)                                 | The same rule applies wherever routing is called, even if a caller forgets to normalize                                                                                   | The DB still requires uppercase, so the API must store the normalized value, not the raw input                                                 |
| **50 states + DC**; territories and military codes rejected                    | Matches the brief's US-only scope; adding PR/GU/VI or AA/AE/AP is a deliberate policy change in one file (`usStates.ts`)                                                  | A customer in Puerto Rico can't order until that decision is made                                                                              |
| **Seed uses the real domain functions**                                        | One source of truth: the seed can't route or transition differently from the API. Each step of each seeded history is checked with `assertTransition`                     | The seed test now checks consistency with the rules, not the rules themselves; those are tested independently against the brief in `test/unit` |
| **Drift test: DB `order_status` domain vs `ORDER_STATUSES`**                   | The status list exists in SQL and TypeScript, and no compiler checks across that boundary. The test reads the constraint definition from Postgres                         | Parses `pg_get_constraintdef` output with a regex. If Postgres changes that format, the test fails (loudly, not silently)                      |
| **100% coverage threshold on `src/domain` only** (project-wide 80% in Phase 5) | Business rules must be fully tested; enforced, so CI fails if it drops (verified: exit code 1 when a domain file is untested)                                             | Coverage ≠ correctness, which is why the domain was also mutation-tested by hand                                                               |

---

## 11. API (Phase 4)

| Choice                                                                                                   | Why                                                                                                                                  | Trade-off                                                                                        |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| **camelCase JSON, snake_case DB**, mapped in the service layer                                           | JS/TS convention for clients; SQL convention in the DB; the mapping is one small function (`toSummary`)                              | A mapping step to keep in sync (response schemas catch mistakes)                                 |
| **Strict request objects** (unknown fields → 400)                                                        | A typo (`shipToSate`) gets a clear "Unrecognized key" instead of being ignored                                                       | Clients can't send extra fields "for later"; adding optional fields is still backward-compatible |
| **Responses validated against their schemas**                                                            | A response can never contain a field we didn't declare (no accidental column leaks)                                                  | A small cost per response; a mismatch is a 500 (our bug), logged with the Zod issues             |
| **JSON only**: removed Fastify's default `text/plain` parser                                             | `text/plain` gave a confusing "expected object, received string"; now it's a clear 415                                               | None for this API                                                                                |
| **`Idempotency-Key` required** on `POST /orders`, checked in a `preValidation` hook                      | A specific `MISSING_IDEMPOTENCY_KEY` error even when the body is also invalid                                                        | Clients must generate keys (one UUID per logical request)                                        |
| **Fingerprint = SHA-256 of the validated, normalized body**, keys sorted                                 | Key order, `tx` vs `TX` and SKU case don't make a retry look like a different request                                                | Item **order** does count as different (arrays are compared as-is)                               |
| **Only successful creates are stored** (in the same transaction)                                         | A failed create (400/409) leaves no key behind; the client can fix the request and retry with the same key                           | Retries of a failing request re-run validation each time (cheap)                                 |
| **Replay returns the original response snapshot** + `Idempotent-Replayed: true`                          | That's the idempotency contract: the same request gets the same answer                                                               | A replay can show an older status than the order has now; clients should `GET` for current state |
| **Keys are global** and never expire (yet)                                                               | One API client; simplest correct design                                                                                              | Multi-tenant would key on `(client_id, key)`; add a 24h cleanup job + `created_at` index         |
| **Transitions lock the order row** (`SELECT … FOR UPDATE`)                                               | Proven: without it, 20 concurrent `created → allocated` produced 10 successes and 10 duplicate events                                | Concurrent transitions on one order run one at a time (fine: they're milliseconds)               |
| **409 for invalid transitions** with the allowed statuses in the message                                 | It's a conflict with the resource's current state, not a malformed request                                                           | `details` is reserved for 400s; the allowed list is in the message text                          |
| **Unknown `?warehouse=` is a 400**, not an empty list                                                    | An empty list for a typo looks like "no orders", a support ticket waiting to happen                                                  | One extra lookup query per filtered request                                                      |
| **Cursor = base64url of the exact µs timestamp (text) + id**; fetch `limit + 1`                          | Opaque to clients; full precision (proven: a ms cursor skips rows); `limit + 1` tells us if there's a next page without a `COUNT(*)` | No total count and no "jump to page N", by design for keyset pagination                          |
| **Pool timeouts**: `statement_timeout` 10s, `lock_timeout` 5s, `idle_in_transaction_session_timeout` 30s | One stuck query, lock or forgotten transaction can't hang requests and drain the pool                                                | A legitimately slow query (none today) would need a higher limit                                 |
| **Seed uses the shared `withTransaction` helper**                                                        | One implementation of BEGIN/COMMIT/ROLLBACK/release, including destroying a broken connection                                        | None                                                                                             |
