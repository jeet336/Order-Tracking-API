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

_Planned for Phase 4, written when implemented: row locking with `SELECT ... FOR UPDATE`, idempotency inside one transaction, and the cursor timestamp-precision gotcha._
