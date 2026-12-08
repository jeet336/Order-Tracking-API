# Learning Notes

Short explanations of the concepts used in each phase, plus questions an interviewer might ask, each with a short answer.

---

## Phase 1: Setup

### 1. TypeScript strict mode, and why imports end in `.js`

`strict: true` turns on the checks that catch real bugs, e.g. "this value might be `undefined`". We also enabled `noUncheckedIndexedAccess`: `rows[0]` is typed as `Row | undefined`, because an SQL query can return zero rows, and the compiler makes us handle that.

The project is an ES module (`"type": "module"`), so Node needs the **real file name** of every import. TypeScript doesn't rename imports when it compiles, so we write `import { buildApp } from './app.js'` even though the source file is `app.ts`. At runtime, it is a `.js` file.

> **Q: What does `strict` mode give you, and what's one thing it would have caught?**
> A: It enables `strictNullChecks`, `noImplicitAny` and more. For example, `pool.query(...).rows[0].id` fails to compile with `noUncheckedIndexedAccess`, because the row might not exist. That forces a "not found → 404" branch instead of a runtime `TypeError` → 500.

### 2. `buildApp()` vs `server.ts`, and dependency injection

`buildApp({ pool })` builds the app and **returns it without listening on a port**. `server.ts` is the only file that reads env vars, creates the real pool and calls `listen()`. Tests call `buildApp` with a pool for the _test_ database and send fake requests with `app.inject()`. No network or port is involved, so tests are fast and run exactly the same code as production.

Passing the pool in (instead of importing a global one) is **dependency injection**: the caller decides which database the app talks to.

> **Q: How do you test HTTP endpoints without starting a server?**
> A: Fastify's `inject()` simulates a request through the full lifecycle (hooks, validation, handler, error handler) in memory. Because the app is built by a factory function, each test can build an app wired to a test database.

### 3. Connection pools, and the error that crashes Node

Opening a Postgres connection is slow (TCP plus authentication), so `pg.Pool` keeps up to 10 connections open and lends one out per query. Two settings matter in production:

- `connectionTimeoutMillis: 5000`: if the DB is down, fail after 5s instead of hanging the request forever.
- `pool.on('error', ...)`: if Postgres drops an **idle** connection (restart, failover), the pool emits an `'error'` event. In Node, an `'error'` event with no listener **crashes the process**. We saw this event for real when stopping Postgres during manual testing. The listener logged it and the server kept running.

> **Q: Postgres restarts. What happens to your Node service?**
> A: Idle pooled connections are terminated (error `57P01`). With a pool `'error'` listener, that's logged and the dead connection is discarded. Requests during the outage fail fast with 503 (connection timeout), and the pool reconnects automatically when the DB is back. Without the listener the process would crash.

### 4. Validating config at startup (fail fast)

`config.ts` parses `process.env` with a Zod schema. A missing `DATABASE_URL` or `PORT=70000` stops the app at startup with a clear message, instead of failing on the first request. Zod also **converts** types: env vars are always strings, so `z.coerce.number()` turns `"3000"` into `3000`.

Precedence: real environment variables win over `.env`. This lets CI or production inject values without editing files.

> **Q: Where do secrets live, and how do you stop them leaking into git?**
> A: In environment variables injected by the platform (CI secrets, a secret manager). Locally they come from a git-ignored `.env`. Only `.env.example`, with non-secret local defaults, is committed.

### 5. Health checks, request IDs, structured logs, graceful shutdown

- **`/health` checks the dependency, not just the process**: it runs `SELECT 1`. If the DB is down it returns **503**, so a load balancer stops routing traffic to this instance.
- **Request IDs:** every response has an `x-request-id` header, and every log line for that request carries the same `reqId`. A caller can send their own ID to trace a request across services.
- **Structured logs:** in production, pino writes one JSON object per line, which a log platform can filter on (`reqId`, `statusCode`).
- **Graceful shutdown:** on `SIGTERM` (sent by Docker/Kubernetes when stopping a container) we stop accepting new connections, let in-flight requests finish, close the pool, and exit 0.

> **Q: Why handle SIGTERM instead of letting the process die?**
> A: During a deploy, the old instance gets SIGTERM. If it exits immediately, requests that are mid-flight (possibly mid-transaction) get cut off and clients see errors. Graceful shutdown lets them finish first.

### Phase 1 review (self-quiz)

Answer these from memory first, then check. A combined quiz over all phases happens before Phase 7.

**Q1. `server.ts` creates the pool and passes it into `buildApp({ pool })` instead of `app.ts` creating its own pool from `DATABASE_URL`. What does that let tests do, and what could go wrong otherwise?**

> **Model answer:** Tests choose the database. They pass a pool for `order_tracking_test`, or, as in the 503 test, a pool pointing at a dead port to simulate an outage without stopping Docker. If `app.ts` built its own pool from `DATABASE_URL`:
>
> - tests would silently run against the **dev** database, and later phases' tests truncate tables;
> - you couldn't simulate a broken database;
> - the test couldn't close the pool in `afterAll`, so open connections would keep the test process hanging.
>
> The caller that creates a resource is also the one that closes it.

**Q2. Someone deploys with `PORT=abc` and no `DATABASE_URL`. What happens at startup, and why is that better than starting anyway?**

> **Model answer:** `loadConfig()` fails validation and the process prints **both** problems at once (Zod reports every issue, not just the first), then exits with code 1 **before** listening on a port. That's better because the failure happens at deploy time, in one obvious place: the orchestrator sees the new version crash, the rollout stops, and the old version keeps serving. Starting anyway would mean a server that looks healthy but fails on the first real request with a confusing error (`NaN` port, or `pg` trying to connect to a default `localhost`).

**Q3. A simpler `/health` could just return `200` without touching the database. During the Phase 1 outage drill (Postgres stopped), what would that have told the load balancer, and what would users have seen?**

> **Model answer:** It would have kept saying "healthy" while every real request failed. The load balancer would keep sending users to a broken instance, they would get 500s or timeouts, and nothing would fail over or alert. Because our `/health` actually runs `SELECT 1`, it returned 503, so traffic can be moved away from the instance and monitoring can page someone.

**Gap worth knowing: liveness vs readiness.** Kubernetes uses two different probes:

- **Liveness** ("is the process stuck?"): if this fails, the container is **restarted**. It should _not_ check the database. Otherwise a database outage makes every pod fail liveness and restart in a loop, and restarting doesn't fix the database.
- **Readiness** ("should I receive traffic right now?"): if this fails, the pod is taken out of the load balancer but **not** restarted. This is the right place for a dependency check.

Our `/health` is a **readiness** check. A production setup would add a trivial `/livez` that returns 200 whenever the event loop is responsive.

> **Q: Should your health check include the database?**
> A: For readiness, yes: an instance that can't reach its DB shouldn't get traffic. For liveness, no: restarting the app can't fix the DB, and it would turn a DB blip into a restart storm.

---

## Phase 2: Data model

### 1. Migrations: versioned, transactional schema changes

A migration is a numbered SQL file with an **Up** part (apply the change) and a **Down** part (undo it). The table `pgmigrations` records which ones have run, so `npm run migrate` applies only the new ones. Every environment (your laptop, CI, production) reaches the same schema by replaying the same files in order.

Postgres can **roll back DDL** (`CREATE TABLE`, `ALTER TABLE`…), which many databases can't. We run all pending migrations in one transaction, so a failure leaves nothing half-applied. We proved it: 5 good migrations + 1 broken → zero tables afterwards. The runner also takes an **advisory lock**, a named app-level lock in Postgres, so two deploys can't migrate at once.

> **Q: How do you roll back a bad deploy that included a migration?**
> A: Run the down migration, but only if it's safe. Dropping a column you just added is fine; reverting a migration that dropped data can't bring the data back. That's why teams prefer **expand/contract** changes: add the new column, deploy code that writes both, backfill, switch reads, then remove the old column in a later release. Each step is backward-compatible, so rolling back the code alone is enough. Our down migrations are run on every test run, so we know they work.

### 2. Database constraints vs application validation

Zod in the API gives **friendly 400s**. Constraints in the database are the **guarantee**. You need both, because the API isn't the only writer (scripts, manual fixes, future services), and because a check in code has a **race condition**:

```
Request A: SELECT ... WHERE external_order_id = 'X'  → none
Request B: SELECT ... WHERE external_order_id = 'X'  → none
Request A: INSERT 'X'  ✓
Request B: INSERT 'X'  ✓   ← duplicate, unless a UNIQUE index stops it
```

With `UNIQUE`, request B gets error `23505`, which the API turns into `409`. Tests assert the **constraint name** (`orders_external_order_id_key`), not just "an error happened", so a test can't pass because of an unrelated error.

> **Q: If you validate in the API, why also add constraints in the database?**
> A: Three reasons. Other writers bypass the API; concurrent requests can both pass an in-code check (only a unique index serializes them); and bugs happen. Put invariants in the DB, policy (limits, allowed states, friendly messages) in code. Name the constraints so DB errors can be mapped to clean API errors.

### 3. Composite indexes and keyset pagination

An index on `(status, created_at, id)` is like a phone book sorted by status, then time, then id. For `WHERE status = 'shipped' ORDER BY created_at DESC, id DESC LIMIT 20`, Postgres jumps to the "shipped" section and reads 20 entries **already in order**. With `(created_at, id) < (cursor)` it starts mid-section, so page 500 costs the same as page 1. `OFFSET 10000` would read and throw away 10,000 rows.

Rules of thumb:

- equality columns first, sort columns after;
- include a unique tie-breaker (`id`) because `created_at` isn't unique;
- a B-tree can be read **backwards**, so an ascending index serves `DESC`.

Check with `EXPLAIN`: we saw `Index Only Scan Backward ... Index Cond: (status = 'shipped') AND (ROW(created_at, id) < ...)`.

> **Q: Your list endpoint is slow on page 1000. Why, and how do you fix it?**
> A: It's probably `OFFSET` pagination: the DB reads and discards all earlier rows. Switch to **keyset (cursor) pagination**: `WHERE (created_at, id) < ($last_created_at, $last_id) ORDER BY created_at DESC, id DESC LIMIT n`, backed by an index on the filter columns followed by `(created_at, id)`. Confirm with `EXPLAIN` that the condition appears in `Index Cond`.

### 4. Transactions, and the pool gotcha

`BEGIN` … `COMMIT` makes several statements all-or-nothing; `ROLLBACK` undoes everything since `BEGIN`. The seed creates orders, items and events in one transaction: if any insert fails, nothing is written.

**Gotcha with a connection pool:** a transaction belongs to **one connection**. Calling `pool.query('BEGIN')` and then `pool.query('INSERT …')` may use _two different_ connections, so the INSERT isn't in the transaction at all. That's why the seed does `const client = await pool.connect()`, runs `BEGIN`/queries/`COMMIT` on that client, and calls `client.release()` in `finally`. Forgetting `release()` leaks the connection, and after 10 leaks the pool is empty and every request hangs.

> **Q: What goes wrong if you run `BEGIN` with `pool.query()`?**
> A: Each `pool.query` can borrow a different connection. The `BEGIN` opens a transaction on connection 1 and returns it to the pool still "in transaction"; the next statement may run on connection 2 with no transaction, and a later request may pick up connection 1 and unknowingly run inside the stale transaction. Use one checked-out client for the whole transaction, and always release it in `finally`.

### 5. Triggers, and `now()` being the transaction start time

A **trigger** runs a function automatically on INSERT/UPDATE/DELETE. Ours sets `updated_at = now()` before every UPDATE that actually changes the row. It's correct even for manual SQL fixes, and it even overrides a stale value written by hand.

Two things to know:

- **`now()` returns the time the transaction started**, not the wall-clock time of the statement (that's `clock_timestamp()`). Everything in one transaction gets the same timestamp, which is why events are ordered by `id`, not `created_at`.
- **Triggers are hidden logic.** Our own test was fooled: it back-dated `updated_at` with an UPDATE, the trigger silently reset it to `now()`, and two tests passed for the wrong reason. Only the third ("no-op update doesn't bump it") failed and exposed it. The fix was to back-date at INSERT time and assert the precondition. Then we dropped the trigger to confirm the tests fail without it (a small **mutation test**).

> **Q: How do you know a test actually tests something?**
> A: Break the code it protects and watch it fail. We dropped the `updated_at` trigger and the trigger tests went red; before the fix they would have stayed green. Also assert preconditions in setup, so a test can't pass because its starting state was already the expected end state.

---

## Phase 3: Domain logic

### 1. Pure functions: the "functional core"

A **pure function** depends only on its inputs and has no side effects: no database, no network, no clock, no logging. `routeWarehouse('TX')` returns `'DAL'` every time, anywhere. That's why 134 unit tests run in milliseconds with no setup, and why a failure points straight at the rule that's wrong.

The pattern is called **functional core, imperative shell**: business rules live in pure functions (`src/domain`), and the "shell" (routes, services, repositories) does the I/O and calls them. The domain doesn't even know HTTP exists: it throws `InvalidTransitionError`, and the API layer decides that means `409`.

> **Q: Why keep business rules out of route handlers?**
> A: Rules in handlers can only be tested through HTTP and a database: slow, lots of setup, and failures are ambiguous. Pure functions can be tested exhaustively (we test all 49 status pairs) and reused anywhere: the seed script uses the same `routeWarehouse` and `assertTransition` as the API will. If the rules change, there's one place to edit.

### 2. `as const`, derived types, and exhaustive `Record`s

```ts
export const ORDER_STATUSES = ['created', 'allocated', /* ... */ 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number]; // 'created' | 'allocated' | ...
const TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = { created: [...], /* ... */ };
```

- `as const` keeps the exact string values instead of widening them to `string[]`.
- `(typeof X)[number]` turns the array into a union type, so the list is written **once** and the type follows.
- `Record<OrderStatus, …>` requires a key for **every** status. We proved it: adding `'returned'` to the list made `tsc` fail with `TS2741: Property 'returned' is missing`. The compiler forces you to decide the new status's transitions.

> **Q: How do you make sure that adding a new enum value can't be forgotten somewhere?**
> A: Derive the type from one list, and use exhaustive structures such as `Record<Union, …>`, or a `switch` with a `never` check in the `default` branch, so the compiler flags every place that needs updating. Across a boundary the compiler can't see (here, the Postgres `order_status` domain), add a **drift test** that compares the two lists.

### 3. Type guards, and the `in` trap

TypeScript types disappear at runtime. A JSON body is just `unknown` until you check it. A **type guard** is a function that returns `value is OrderStatus`; after it returns true, TypeScript treats the value as that type.

The trap: `value in TRANSITIONS` looks like a fine check, but `in` also sees **inherited** properties, so `'toString' in {}` is `true`. With that check, a request with `"to": "toString"` would pass validation and then crash. Our guard checks the explicit list, and a mutation test proved the `in` version fails 5 tests.

> **Q: What's wrong with `if (key in obj)` or `obj[key]` for user-supplied keys?**
> A: Every object inherits `toString`, `constructor`, `__proto__` and so on, so `in` and bracket lookup both "find" them. That causes logic bugs and, in the worst case, prototype pollution. Check against an explicit allow-list, use `Object.hasOwn(obj, key)`, or use a `Map` / `Object.create(null)` for lookups.

### 4. Table-driven tests, an independent "oracle", and mutation testing

`it.each(pairs)` runs one named test per row, which is how we get 49 transition tests from a few lines. The key rule: **the expected answers are written by hand from the brief**, not computed from the code's own `TRANSITIONS` table. Otherwise a wrong table would test itself and pass.

**Coverage only proves lines ran, not that results were checked.** So we did **mutation testing** by hand: introduce a bug (allow `packed → cancelled`, drop AZ from VER, skip input normalization, use `in`), and confirm tests fail. All four were caught. A real tool such as Stryker automates this.

> **Q: You have 100% coverage. Are you done?**
> A: No. Coverage says each line executed, not that a test would notice a wrong answer. A test with no assertions gives coverage too. Check test strength with mutation testing: break the code on purpose and see whether tests fail. Also make sure expected values come from the spec, not from the implementation.

### 5. Custom error classes

`class InvalidTransitionError extends Error` carries structured data (`from`, `to`, `allowed`) plus a readable message. Callers can `catch (err) { if (err instanceof InvalidTransitionError) … }` and build an API response from the fields instead of parsing message text. We set `this.name` so logs and stack traces show the real class name instead of a generic `Error`.

> **Q: Why throw a custom error instead of returning `false` or throwing `new Error('...')`?**
> A: A boolean loses the reason, and a plain `Error` forces callers to string-match messages, which breaks as soon as someone rewords them. A typed error carries machine-readable fields, can be mapped to an HTTP status in one place (`InvalidTransitionError` → `409`), and keeps the domain independent of HTTP.

---

## Phase 4: API

### 1. Row locking with `SELECT ... FOR UPDATE`

**The problem.** A transition is "read the status, check the rule, write the new status". If two requests do that at the same moment, both read `created`, both decide `created → allocated` is legal, and both write. That's like two warehouse workers both confirming the same pick.

**The fix.** Inside the transaction we read with `SELECT status FROM orders WHERE id = $1 FOR UPDATE`. That **locks the row** until our transaction ends. A second request for the same order waits at that line; when it continues, it sees the status the first one committed (`allocated`), and the rule check correctly rejects it with 409. Other orders aren't affected: the lock is per row.

**Proven here, not just claimed:**

| 20 simultaneous `created → allocated` | with `FOR UPDATE` | without (mutation) |
| ------------------------------------- | ----------------- | ------------------ |
| successful responses                  | 1                 | 10                 |
| `created → allocated` events written  | 1                 | 10                 |

Database constraints didn't catch it, because every duplicate event is a valid row on its own. Only the lock serializes the requests. We also set `lock_timeout = 5s`, so a request never waits forever behind a stuck transaction.

> **Q: Two requests try to change the same order's status at the same time. What happens in your API?**
> A: Each runs in a transaction that first does `SELECT … FOR UPDATE` on the order row. The second request blocks until the first commits, then re-reads the latest status and validates its transition against that, so you get one success and a clean 409, never two conflicting writes. The alternative is **optimistic locking**: a `version` column and `UPDATE … WHERE id = $1 AND version = $2`, where 0 rows updated means someone else won and you retry. Pessimistic locking (`FOR UPDATE`) fits here because transitions are short and conflicts on one order are rare but must never both win.

### 2. Idempotency inside one transaction

**The problem.** Networks fail _after_ the server did the work: the client times out, retries, and without protection creates a second order. The client sends an `Idempotency-Key` (e.g. a UUID) and reuses it on every retry of the same logical request.

**How it works, all in ONE transaction:**

1. `INSERT INTO idempotency_keys (key, request_hash) … ON CONFLICT DO NOTHING`, which **claims** the key.
2. If the key already existed: same body fingerprint → return the **stored** response (header `Idempotent-Replayed: true`); different body → **422**.
3. Otherwise create the order, items and first event, store the response on the key row, and commit.

**Why one transaction matters:** the key and the order commit together, or neither does. If creating the order fails (e.g. duplicate `externalOrderId` → 409), the key claim rolls back too, so the client can fix the problem and retry with the same key. **Why it's safe under concurrency:** if two requests with the same key arrive together, the second one's `INSERT` **waits** on the unique index until the first commits, then sees the key and replays. Proven: 20 simultaneous identical requests → 1 order, 1 fresh response, 19 replays with the same id.

Details worth knowing: the fingerprint is SHA-256 of the **validated** body with keys sorted, so key order and `tx`/`TX` don't count as "different". A replay returns the **original response snapshot** (e.g. `status: created`), even if the order has moved on since. That's what "repeat the same response" means.

> **Q: How would you make a "create payment / create order" endpoint safe to retry?**
> A: Require an idempotency key. Store key, request fingerprint and response in the same database transaction as the business write. On a repeat: same fingerprint → return the stored response; different fingerprint → reject (422). Rely on a unique constraint on the key, not a "check then insert" in code, so concurrent duplicates serialize. Expire keys after a retention window (e.g. 24h).

### 3. The cursor timestamp-precision trap

**The problem.** Pagination uses the last row's `(created_at, id)` as the cursor: "give me rows older than this". Postgres stores `created_at` with **microseconds** (`12:00:00.123900`), but a JavaScript `Date` only holds **milliseconds**. If the cursor goes through a `Date`, it becomes `12:00:00.123000`, and "older than .123000" **jumps over every row in that same millisecond**.

**Proven here:** three orders inside one millisecond, paged one at a time:

```
µs cursor (what we built):   P-1 → P-2 → P-3 → P-4
ms cursor (via JS Date):     P-1 → P-4          ← P-2 and P-3 silently vanish
```

No error, no warning: orders just never appear in the list. **The fix:** the query also returns `to_char(created_at AT TIME ZONE 'UTC', '…US"Z"')`, the exact timestamp as text, and the cursor carries that string. It never passes through `Date`. The cursor is base64url-encoded so clients treat it as opaque. (The `createdAt` shown _in_ responses is milliseconds, which is fine for display.)

> **Q: Your paginated list sometimes misses records, but only under load. What could cause it?**
> A: Classic causes: (1) `OFFSET` pagination while rows are inserted or deleted between pages, so rows shift; (2) keyset pagination on a non-unique column without a tie-breaker; (3) **precision loss in the cursor**, e.g. a microsecond timestamp rounded to milliseconds by the client language, which skips rows created in the same millisecond. That's why it only happens under load. Fix: keyset on `(created_at, id)` and keep the cursor value at full precision.

### 4. One schema for validation, types and docs

Each request and response shape is one Zod schema. `fastify-type-provider-zod` uses it to **validate** requests (400 with field-level `details`), to give handlers **TypeScript types** (`request.body.items` is typed), to **validate responses** (a response that doesn't match its schema is a 500, so we can't leak a column by accident), and to **generate the OpenAPI docs** at `/docs`. One source, so the docs can't drift from what the code does.

Request objects are **strict**: an unknown field like `shipToSate` is a 400 ("Unrecognized key") instead of being silently ignored, which would have turned a typo into a confusing "shipToState is required".

> **Q: How do you keep API documentation accurate?**
> A: Generate it from the same schemas that validate requests and responses, so they can't diverge. Then check the generated spec itself: we found the spec had **broken `$ref`s** (named schemas weren't published under `components`) and fixed it by verifying that every reference resolves.

### 5. Mapping errors in one place

Every failure becomes `{ "error": { "code", "message", "details?" } }` in **one** error handler:

- schema validation → 400 `VALIDATION_ERROR`;
- `InvalidTransitionError` → 409 `INVALID_TRANSITION`;
- unique violation on `orders_external_order_id_key` → 409 `DUPLICATE_ORDER`;
- Fastify's own errors → readable codes (`UNSUPPORTED_MEDIA_TYPE`, not `FST_ERR_…`);
- anything unexpected → 500 `INTERNAL_ERROR`, fully logged, and **nothing internal** in the response.

The domain and repositories never think about HTTP status codes.

> **Q: How do you avoid leaking internals (stack traces, SQL) in API errors?**
> A: One central error handler with an allow-list: known errors map to safe codes and messages; everything else becomes a generic 500 while the full error goes to the logs with the request id. Clients get the `x-request-id` to quote to support.

---
