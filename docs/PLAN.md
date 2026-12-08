# Order Tracking API: Plan

Status: **approved 2026-12-08** (decisions recorded in section 9)

A small, production-style REST API that tracks fulfillment orders through a status state machine, routes each order to a warehouse, and keeps an audit trail of every status change.

---

## 1. Environment check (done before planning)

| Tool     | Found                  | Notes                                                                                   |
| -------- | ---------------------- | --------------------------------------------------------------------------------------- |
| Node.js  | v20.19.2               | Node 20 reached end-of-life in April 2026, so we **switch to Node 24 LTS** (decision 2) |
| npm      | 10.8.2                 | OK                                                                                      |
| git      | 2.54.0                 | Repo already initialised, remote `origin` = `github.com/jeet336/Order-Tracking-API`     |
| Docker   | not installed at first | Docker Desktop installed (decision 1)                                                   |
| Homebrew | 7.0.12                 | Available for installing tools                                                          |

---

## 2. Stack

As specified in the brief, plus a few small supporting packages (marked ➕), each with a reason:

| Concern               | Choice                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime / language    | Node.js 24 LTS (`.nvmrc`, `engines: >=24`) + TypeScript (`strict: true`, plus `noUncheckedIndexedAccess`)                                   |
| HTTP server           | Fastify 5                                                                                                                                   |
| Database              | PostgreSQL 16 in Docker Compose                                                                                                             |
| DB access             | `pg` driver, raw SQL, no ORM                                                                                                                |
| Migrations            | `node-pg-migrate` with **`.sql` migration files** (plain SQL, `-- Up` / `-- Down` sections)                                                 |
| Validation            | Zod                                                                                                                                         |
| ➕ Zod ↔ Fastify glue | `fastify-type-provider-zod`: one Zod schema drives request validation, TypeScript types **and** the OpenAPI docs, so they can't drift apart |
| Docs                  | `@fastify/swagger` + `@fastify/swagger-ui` at `/docs`                                                                                       |
| Logging               | pino (Fastify's built-in logger); ➕ `pino-pretty` in dev only                                                                              |
| Tests                 | Vitest + `app.inject()`, real Postgres test database; ➕ `@vitest/coverage-v8` for coverage                                                 |
| ➕ Dev runner         | `tsx` (runs TypeScript directly, with watch mode)                                                                                           |
| Lint / format         | ESLint (flat config, `typescript-eslint`) + Prettier (`eslint-config-prettier` so they don't fight)                                         |
| CI                    | GitHub Actions with a Postgres service container                                                                                            |

Exact package versions are chosen at install time and recorded in `docs/DECISIONS.md`.

---

## 3. Folder structure

```
Order-Tracking-API/
├── .github/workflows/ci.yml
├── docker-compose.yml            # Postgres 16 with a healthcheck
├── docker/
│   └── init-test-db.sql          # creates the separate order_tracking_test database
├── migrations/                   # node-pg-migrate SQL files, run in order
│   ├── <ts>_create-warehouses.sql
│   ├── <ts>_create-orders.sql
│   ├── ...
├── scripts/
│   └── seed.ts                   # 3 warehouses + ~20 orders (safe to re-run)
├── src/
│   ├── server.ts                 # entry point: build app, listen, graceful shutdown
│   ├── app.ts                    # buildApp(): plugins, routes, error handler (tests use this too)
│   ├── config.ts                 # reads + validates env vars with Zod, fails fast
│   ├── db/
│   │   ├── pool.ts               # pg Pool
│   │   └── transaction.ts        # withTransaction(fn): BEGIN / COMMIT / ROLLBACK helper
│   ├── domain/                   # pure functions, no DB, no HTTP
│   │   ├── orderStatus.ts        # state machine
│   │   └── routing.ts            # ship_to_state → warehouse code
│   ├── errors.ts                 # AppError class + one error handler → consistent JSON
│   ├── repositories/             # SQL lives here and only here
│   │   ├── orders.repo.ts
│   │   ├── warehouses.repo.ts
│   │   └── idempotency.repo.ts
│   ├── services/
│   │   └── orders.service.ts     # business flow: transactions, idempotency, transitions
│   ├── routes/                   # HTTP layer: schemas, status codes, calls services
│   │   ├── health.ts
│   │   ├── orders.ts
│   │   └── warehouses.ts
│   └── schemas/                  # Zod schemas for requests/responses
├── test/
│   ├── unit/                     # domain logic, no DB
│   ├── integration/              # real HTTP (inject) + real test DB
│   └── helpers/                  # build app, reset DB, factories
├── docs/
│   ├── PLAN.md                   # this file
│   ├── DECISIONS.md              # why the schema/design looks the way it does (Phase 2+)
│   ├── LEARNING_NOTES.md         # 3–5 concepts + interview Q&A per phase
│   └── AI_WORKFLOW.md            # what was asked, proposed, wrong, changed, verified
├── .env.example                  # committed; .env is git-ignored
├── eslint.config.js, .prettierrc, tsconfig.json, vitest.config.ts
└── README.md                     # Phase 7
```

**Why three layers (routes → services → repositories)?** Each layer has one job: routes deal with HTTP, services deal with business rules and transactions, repositories deal with SQL. That keeps the pure domain logic testable without a database and makes it obvious where to look when debugging.

---

## 4. Database schema

> **Updated in Phase 2.** The authoritative schema is now the SQL in [`migrations/`](../migrations), with the reasoning in [`DECISIONS.md`](DECISIONS.md). Changes from the sketch below: `text` + CHECK instead of `char(2)`; named constraints; a trigger maintains `updated_at`; explicit `ON DELETE` (items CASCADE, events and warehouses RESTRICT); extra checks on `order_events` and `idempotency_keys`; SKUs must be uppercase.

```sql
-- One definition of the allowed statuses, reused by every column that stores a status.
CREATE DOMAIN order_status AS text
  CHECK (VALUE IN ('created','allocated','picked','packed','shipped','delivered','cancelled'));

CREATE TABLE warehouses (
  id     integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code   text    NOT NULL UNIQUE CHECK (code ~ '^[A-Z]{3}$'),     -- DAL, VER, OHI
  name   text    NOT NULL,
  state  char(2) NOT NULL CHECK (state ~ '^[A-Z]{2}$')
);

CREATE TABLE orders (
  id                 uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  external_order_id  text         NOT NULL UNIQUE CHECK (length(external_order_id) BETWEEN 1 AND 100),
  customer_name      text         NOT NULL CHECK (length(customer_name) BETWEEN 1 AND 200),
  ship_to_state      char(2)      NOT NULL CHECK (ship_to_state ~ '^[A-Z]{2}$'),
  status             order_status NOT NULL DEFAULT 'created',
  warehouse_id       integer      NOT NULL REFERENCES warehouses(id),
  created_at         timestamptz  NOT NULL DEFAULT now(),
  updated_at         timestamptz  NOT NULL DEFAULT now()
);
-- Support the list endpoint: newest first, optionally filtered by status or warehouse.
CREATE INDEX orders_created_idx   ON orders (created_at DESC, id DESC);
CREATE INDEX orders_status_idx    ON orders (status, created_at DESC, id DESC);
CREATE INDEX orders_warehouse_idx ON orders (warehouse_id, created_at DESC, id DESC);

CREATE TABLE order_items (
  id        bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id  uuid    NOT NULL REFERENCES orders(id),
  sku       text    NOT NULL CHECK (length(sku) BETWEEN 1 AND 64),
  quantity  integer NOT NULL CHECK (quantity > 0),
  UNIQUE (order_id, sku)          -- one line per SKU per order; also indexes order_id
);

CREATE TABLE order_events (
  id           bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id     uuid         NOT NULL REFERENCES orders(id),
  from_status  order_status NULL,          -- NULL only for the initial "created" event
  to_status    order_status NOT NULL,
  note         text         NULL CHECK (length(note) <= 500),
  created_at   timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events (order_id, id);

CREATE TABLE idempotency_keys (
  key              text        PRIMARY KEY CHECK (length(key) BETWEEN 1 AND 255),
  request_hash     char(64)    NOT NULL,   -- SHA-256 hex of the canonicalised request body
  response_status  smallint    NULL,       -- ➕ added to the brief's columns so a replay returns the same status code
  response_body    jsonb       NULL,       -- filled in the same transaction that creates the order
  created_at       timestamptz NOT NULL DEFAULT now()
);
```

Key choices (written up properly in `DECISIONS.md` in Phase 2):

- **Status as a `DOMAIN` over `text` with a CHECK, not a Postgres `ENUM`.** Same safety, but changing the list later is a simple migration (enums are awkward to alter), and the list is defined once.
- **Explicit `ON DELETE` per foreign key** _(changed in Phase 2)_: events and warehouses use RESTRICT, so an order with history can never be deleted by accident; items CASCADE, which only matters in a deliberate purge after the events are removed.
- **Creating an order writes an initial event** (`NULL → created`), so an order's history is complete from the start.
- **`updated_at` is maintained by a trigger** _(changed in Phase 2)_, so it is correct for every update, including manual SQL fixes.
- **Events are ordered by `id`, not `created_at`.** Postgres `now()` returns the _transaction start_ time, so two events written in one transaction get identical timestamps.

---

## 5. Domain rules

### State machine

```mermaid
stateDiagram-v2
  [*] --> created
  created --> allocated
  allocated --> picked
  picked --> packed
  packed --> shipped
  shipped --> delivered
  created --> cancelled
  allocated --> cancelled
  picked --> cancelled
  delivered --> [*]
  cancelled --> [*]
```

- Implemented as one pure function, `canTransition(from, to)` / `assertTransition(from, to)`, driven by a single lookup table.
- 8 allowed transitions. Unit tests check **all 49 (from, to) pairs** (7 × 7, same-status included), so every allowed and every blocked transition is covered.
- A blocked transition returns **409** with a useful message, for example: `Cannot transition order from 'shipped' to 'cancelled'. Allowed next statuses: delivered.`

### Warehouse routing

| ship_to_state | Warehouse        |
| ------------- | ---------------- |
| TX, OK, LA    | DAL (Dallas)     |
| CA, NV, AZ    | VER (Vernon, CA) |
| anything else | OHI (Ohio)       |

- One pure function, `routeWarehouse(state): 'DAL' | 'VER' | 'OHI'`, with its own unit tests.
- `ship_to_state` is validated as a real US state code (50 states + DC) and uppercased before routing, so `tx` and `TX` route the same way and `ZZ` is a 400.

---

## 6. API

The API uses camelCase JSON (`externalOrderId`). The database uses snake_case (`external_order_id`). The repositories convert between the two.

| Method & path                                   | Success                                           | Main errors                                                                                                       |
| ----------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `GET /health`                                   | 200 `{ status: "ok", db: "up" }`                  | 503 if the DB query fails                                                                                         |
| `POST /orders`                                  | 201 full order (with items + events)              | 400 validation / missing `Idempotency-Key`; 409 duplicate `externalOrderId`; 422 key reused with a different body |
| `GET /orders/:id`                               | 200 order + items + event history                 | 400 not a UUID; 404 not found                                                                                     |
| `GET /orders?status=&warehouse=&limit=&cursor=` | 200 `{ data: [...], nextCursor: string \| null }` | 400 bad filter / limit / cursor                                                                                   |
| `POST /orders/:id/transitions`                  | 200 updated order                                 | 400 bad body; 404 not found; 409 invalid transition                                                               |
| `GET /warehouses`                               | 200 `{ data: [...] }`                             | none                                                                                                              |
| `GET /docs`                                     | Swagger UI                                        | none                                                                                                              |

**Error format (every error, including 404 for unknown routes and 500s):**

```json
{ "error": { "code": "INVALID_TRANSITION", "message": "Cannot transition ...", "details": [] } }
```

Codes: `VALIDATION_ERROR` (400), `MISSING_IDEMPOTENCY_KEY` (400), `NOT_FOUND` (404), `INVALID_TRANSITION` (409), `DUPLICATE_ORDER` (409), `IDEMPOTENCY_KEY_REUSED` (422), `SERVICE_UNAVAILABLE` (503), `INTERNAL_ERROR` (500). `details` holds field-level validation problems and appears only on 400s. A 500 never leaks stack traces or SQL to the client; the details go to the log.

### How the tricky parts work

**Transitions (no lost updates, no orphan events).** Inside one transaction:

1. `SELECT ... FROM orders WHERE id = $1 FOR UPDATE` locks the row, so two simultaneous transitions on the same order can't both succeed.
2. Run the pure state-machine check. If it fails, throw and `ROLLBACK`, so **no event row is written**. An integration test proves this.
3. `UPDATE orders SET status, updated_at = now()` + `INSERT INTO order_events`.
4. `COMMIT`.

**Idempotency for `POST /orders`.** Inside one transaction:

1. Hash the request body (SHA-256 of JSON with sorted keys, so key order doesn't matter).
2. `INSERT INTO idempotency_keys (key, request_hash) ON CONFLICT DO NOTHING`. If another request with the same key is still in flight, Postgres makes this one **wait** until the first commits. That handles double-clicks and retries safely.
3. If the key already existed: same hash → return the stored status and body (a replay); different hash → 422.
4. Otherwise create the order, items and initial event, store the response on the key row, and commit.

Only successful responses are stored. If creation fails (for example a duplicate `externalOrderId`), the whole transaction rolls back, the key is not saved, and the client can retry. Expiring old keys (for example after 24h) is noted as future work.

**Cursor pagination.** Ordered by `(created_at DESC, id DESC)`. The cursor is an opaque base64url token holding the last row's `created_at` and `id`, and the next page is `WHERE (created_at, id) < ($1, $2)`. This is fast at any depth, unlike `OFFSET`, and stable while new orders arrive. One gotcha: Postgres stores microseconds but a JS `Date` only has milliseconds, so the cursor carries the timestamp **as text straight from Postgres**. Otherwise rows can be skipped or repeated. A test covers walking every page with no gaps and no duplicates. `limit` defaults to 20, max 100.

---

## 7. Configuration and safety

- `.env` (git-ignored) holds `DATABASE_URL`, `TEST_DATABASE_URL`, `PORT`, `LOG_LEVEL`. `.env.example` is committed with safe local defaults (the local Docker password only, no real secrets).
- `config.ts` validates env vars with Zod on startup and exits with a clear message if something is missing.
- **Test safety guard:** the test setup refuses to run unless the database name ends in `_test`, so tests can never wipe the dev database.
- Graceful shutdown on `SIGTERM`/`SIGINT`: stop accepting requests, finish in-flight ones, close the DB pool.

---

## 8. Phases

Every phase ends with: run the commands and show real output → explain → update `LEARNING_NOTES.md` and `AI_WORKFLOW.md` → commit → **stop for review**.

| #   | Phase             | What gets built                                                                                                                                                                                                                | Done when (verified by running it)                                                                                                                                                                                                                                                                                    | Commit                                                                      |
| --- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 0   | Plan              | This file                                                                                                                                                                                                                      | You approve it                                                                                                                                                                                                                                                                                                        | `docs: add project plan`                                                    |
| 1   | Setup             | `package.json` scripts, strict `tsconfig`, ESLint + Prettier, Docker Compose (Postgres 16 + healthcheck, `order_tracking` + `order_tracking_test` DBs), `.env.example`, `config.ts`, `buildApp()`, `GET /health`, pino logging | `docker compose up -d` healthy; `npm run dev` → `curl /health` = 200; `npm test` passes (health test hits the real test DB); `npm run lint` clean; `tsc --noEmit` clean                                                                                                                                               | `chore: scaffold project with fastify, postgres and health check`           |
| 2   | Data model        | SQL migrations for all 5 tables, `npm run migrate` (up/down), seed script, `DECISIONS.md`                                                                                                                                      | `migrate up` → `down` → `up` all succeed; `\d+` shows the constraints; seed runs **twice** without duplicating anything; ~20 orders spread across statuses, with event histories that match each status                                                                                                               | `feat: add database schema migrations and seed script`                      |
| 3   | Domain logic      | `orderStatus.ts`, `routing.ts` + unit tests                                                                                                                                                                                    | All 49 transition pairs tested; routing tests for every mapped state, a fallback state, lowercase input; 100% coverage of `src/domain`; seed test switched from its temporary rule copies to the real domain functions                                                                                                | `feat: add order state machine and warehouse routing with tests`            |
| 4   | API               | All endpoints, Zod schemas, error handler, transactions, idempotency, pagination, Swagger at `/docs`                                                                                                                           | Manual `curl` walk-through of every endpoint (happy path + main errors) against the seeded DB, output shown; `/docs` loads; lint + typecheck clean                                                                                                                                                                    | `feat: add orders and warehouses endpoints with idempotency and pagination` |
| 5   | Integration tests | Full test list from the brief, coverage report                                                                                                                                                                                 | All tests green; failed-transition-writes-no-event test passes; coverage ≥ 80% lines, enforced by a Vitest threshold so it can't silently drop; plus, from Phase 4 findings: concurrency tests (same-key creates, duplicate externalOrderId, concurrent transitions), the cursor-precision test, and text/plain → 415 | `test: add integration tests for all endpoints`                             |
| 6   | CI                | `.github/workflows/ci.yml`: `npm ci` → lint → prettier check → typecheck → migrate (Postgres service) → test + coverage                                                                                                        | Pushed to GitHub; the Actions run is green (link shown); one deliberately broken commit on a branch shows it turns red                                                                                                                                                                                                | `ci: add github actions workflow`                                           |
| 7   | README            | Overview, Mermaid architecture diagram, run locally in 5 commands, curl examples, tests/CI, "How this was built with an AI agent"                                                                                              | Combined quiz on all phases done first; every command and curl example in the README re-run from a clean clone and works                                                                                                                                                                                              | `docs: add readme`                                                          |
| 8   | _Optional_        | MCP server exposing `get_order_status(external_order_id)`                                                                                                                                                                      | Only if you say so                                                                                                                                                                                                                                                                                                    |                                                                             |

What the integration tests (Phase 5) will cover:

- **Health:** 200 with the DB up.
- **Create:** 201 happy path; correct warehouse per state; 400 on bad body / empty items / quantity ≤ 0 / bad state; 400 missing key; 409 duplicate `externalOrderId`.
- **Idempotency:** same key + same body → same response and still only one order in the DB; same key + different body → 422; same body with keys in a different order → treated as the same.
- **Get:** 200 with items and events; 404; 400 for a non-UUID id.
- **List:** filter by status, filter by warehouse, both combined; walk every page with a small `limit` with no duplicates or gaps; 400 on a garbage cursor or limit > 100.
- **Transitions:** full happy path `created → delivered` with 6 events; cancel from an allowed status; 409 from a blocked one **with the event count unchanged and status unchanged**; 404 on an unknown order.
- **Warehouses:** lists the 3 warehouses.
- **Errors:** unknown route returns the standard error shape.

Tests run against `order_tracking_test`. Migrations run once before the suite, tables are truncated between tests, and test files run one at a time so they don't step on each other's data.

---

## 9. Decisions (answered before Phase 1)

1. **Docker:** Docker Desktop.
2. **Node:** Node 24 LTS, locally and in CI. `.nvmrc` contains `24`; `package.json` has `"engines": { "node": ">=24" }`.
3. **Initial event:** yes. Creating an order writes a `NULL → created` event.
4. **Duplicate SKUs:** rejected with a 400 and a clear message naming the duplicated SKU (checked in Zod before hitting the DB; `UNIQUE (order_id, sku)` is the backstop). An integration test covers it.
5. **Additions approved:** test-DB name guard, Vitest coverage threshold, `response_status` column.
6. **Learning notes:** when row locking, idempotency-in-one-transaction and cursor timestamp precision are implemented (Phase 4), each gets a simple explanation plus a likely interview question in `LEARNING_NOTES.md`.
7. **GitHub:** push to `github.com/jeet336/Order-Tracking-API` in Phase 6.
