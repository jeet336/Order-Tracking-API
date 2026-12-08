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

---

_Planned for Phase 4, written when implemented: row locking with `SELECT ... FOR UPDATE`, idempotency inside one transaction, and the cursor timestamp-precision gotcha._
