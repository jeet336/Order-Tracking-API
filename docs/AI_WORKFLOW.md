# How this project was built with an AI agent

This is a log of how I (the developer) directed an AI coding agent (Claude Code) through this project, phase by phase: what I asked for, what it proposed, what went wrong or what I changed, and how the result was verified. It includes mistakes on purpose. The point is that the agent's output was checked, not trusted.

---

## Phase 0: Plan

**Asked for:** check the toolchain, then write `docs/PLAN.md` (phases, folder structure, database schema) and stop for approval before any code.

**Agent proposed:** a three-layer design (routes → services → repositories), the full SQL schema, a state-machine diagram, and designs for the three tricky parts: row locking on transitions, idempotency inside one transaction, and keyset pagination with a timestamp-precision gotcha.

**Problems found before any code was written:**

- **Docker was not installed.** The agent stopped and asked instead of silently swapping in a different database setup.
- **Node 20 was installed, but it reached end-of-life in April 2026.** The agent flagged it even though it met the brief's "20+".

**My decisions / changes:**

- Installed Docker Desktop.
- Switched to **Node 24 LTS** (`.nvmrc`, `engines: >=24`, also in CI).
- Approved writing an initial `NULL → created` event for each new order.
- Duplicate SKUs in one order are **rejected with 400**, with a test.
- Approved three additions the agent proposed beyond the brief: a test-database name guard, an enforced coverage threshold, and a `response_status` column on `idempotency_keys`.
- Asked for explanations and interview questions about locking, idempotency and cursor precision in `LEARNING_NOTES.md`.

**Verified by:** reading the plan; versions shown from the real commands.

---

## Phase 1: Setup

**Asked for:** scaffold, strict TypeScript, ESLint/Prettier, Docker Compose Postgres with a separate test DB, `.env.example`, health endpoint, first passing test.

**Agent built:** Fastify app factory (`buildApp`) + `server.ts` entry point, Zod-validated config, pg pool, consistent error format (`{ error: { code, message } }`) for 404/503/500, `GET /health`, request-ID header, structured logging, graceful shutdown, a test-DB safety guard, and 13 tests (unit + integration against the real test DB).

**What went wrong, and how it was caught:**

| #   | Problem                                                                                                                                                             | How it was caught                                                            | Fix                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Docker Desktop was installed but its engine wasn't running, and `docker compose` was "unknown command"                                                              | Agent ran `docker compose version` as I asked, instead of assuming it worked | Launched Docker Desktop; its first start installs the Compose plugin. Re-verified: Docker 29.10.1, Compose v5.8.1                                                                           |
| 2   | Latest TypeScript (7.0) is **incompatible** with typescript-eslint (supports `<6.1`)                                                                                | Agent checked peer dependency ranges _before_ installing                     | Pinned TypeScript `~6.0.3`; reason recorded                                                                                                                                                 |
| 3   | npm 11 blocked esbuild's install script (used by tsx/Vitest)                                                                                                        | npm warning during install                                                   | Verified esbuild and tsx work without it, then recorded an explicit `deny` in `package.json` (least privilege)                                                                              |
| 4   | **Agent's own verification mistake:** it printed `exit: $?` after a pipe (`tsc \| tail`), which reports `tail`'s exit code, not `tsc`'s, so "exit 0" proved nothing | Agent noticed and said so                                                    | Re-ran every check with `set -o pipefail`; all reported results come from those runs                                                                                                        |
| 5   | ESLint `require-await`: health plugin was `async` with no `await`                                                                                                   | `npm run lint`                                                               | Rewrote as a callback-style Fastify plugin instead of disabling the rule                                                                                                                    |
| 6   | Lint failed on `.github/modernize/...mjs`, a file the agent didn't create                                                                                           | `npm run lint`                                                               | Investigated: written by a VS Code extension (Java→Azure migration), already git-ignored by its own `.gitignore`. Excluded from ESLint/Prettier, **not deleted** (it belongs to the editor) |
| 7   | During a manual outage test, one log event dumped ~200 lines, including the pg client's connection internals (`secretKey`)                                          | Reading real logs after stopping Postgres                                    | Pool error listener now logs only `code` + `message` (3 lines)                                                                                                                              |
| 8   | The DB-down 503 was logged twice (WARN + ERROR)                                                                                                                     | Same log review                                                              | Error handler logs only _unexpected_ errors; deliberate `AppError`s are logged where they're thrown, with their cause                                                                       |
| 9   | Dev log timestamps were in UTC (06:39 vs local 12:09)                                                                                                               | Same log review                                                              | `translateTime: 'SYS:HH:MM:ss'`                                                                                                                                                             |

Problems 7–9 passed every automated test. They only showed up when running the real server and reading its output.

**Verified by:**

- `docker compose up -d --wait` → Postgres 16.16 healthy; both `order_tracking` and `order_tracking_test` exist.
- `npm test` → 13/13 passed (health 200, health 503 with a dead DB, unknown route 404, request-ID echo, config validation, test-DB guard).
- **Guard proven live:** running tests with `TEST_DATABASE_URL` pointed at the dev DB → refused (`Refusing to run tests against database "order_tracking"`).
- `npm run typecheck`, `npm run lint`, `npm run build` → exit 0.
- Manual curl against `npm run dev`: `/health` 200 with `x-request-id` echoed; unknown route 404 in the standard error format.
- **Outage drill:** stopped Postgres → `/health` 503, server stayed up; started Postgres → `/health` 200 with no restart.
- Production build: `node dist/server.js` → JSON logs; `SIGTERM` → "Shutting down", exit code 0.

---

## Phase 2: Data model

**Asked for:** migrations for all 5 tables with explicit `ON DELETE`, unique/check constraints, list and pagination indexes, a correctly maintained `updated_at`; `npm run migrate` up and down on both databases; an idempotent seed with realistic orders covering every status and routing rule; DB-level constraint tests; `DECISIONS.md` with the trade-off for each constraint. Also, first: Phase 1 quiz questions with model answers in `LEARNING_NOTES.md`.

**Agent built:** 5 SQL migrations (named constraints, `order_status` domain, `updated_at` trigger, partial unique index for the initial event, 3 list indexes); a migration runner (`npm run migrate` / `migrate:test`, with `down`, `--all`, `--count`); an idempotent seed (20 orders, 27 items, 68 events); 35 new tests (constraints, trigger, ON DELETE, seed validity, migration round trip); `DECISIONS.md`.

**Changes from the approved plan** (flagged to me, not done silently):

- `updated_at` maintained by a **trigger** instead of application code, to meet "maintained correctly" for every writer.
- Explicit `ON DELETE`: items **CASCADE**, events and warehouses **RESTRICT**. The plan said "no cascade"; its goal (orders with history can't be deleted) still holds.
- `text` + CHECK instead of `char(2)`; SKUs must be uppercase so case variants can't bypass the duplicate-SKU rule.

**What went wrong, and how it was caught:**

| #   | Problem                                                                                                                                                                                                      | How it was caught                                                                                                                              | Fix                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **All Phase 2 commands ran on Node 20, not 24.** The agent had dropped the `nvm use` prefix it used in Phase 1; `engines: >=24` doesn't stop `npm run`. Also found: the machine's nvm default was still `20` | Vitest crashed with `Map.groupBy is not a function` (a Node 21+ API) while printing a failure; the agent checked `node -v` instead of guessing | Added `engine-strict=true` (`.npmrc`) and a Node-version check in the test global setup (reads `.nvmrc`), proven to refuse on Node 20. **Re-ran every migration, seed and test on Node 24** |
| 2   | **A test passed for the wrong reason.** Trigger tests back-dated `updated_at` with an UPDATE, but the trigger reset it to `now()`, so the "is bumped" tests were green trivially                             | The third trigger test ("no-op doesn't bump") failed                                                                                           | Back-date at INSERT, assert the precondition in `beforeEach`, then a **mutation check**: dropped the trigger and confirmed the tests go red                                                 |
| 3   | Verification script bugs: `$CMD` not word-split (the shell is zsh, not bash), and a psql query that referenced a table that didn't exist yet inside a `CASE` (Postgres resolves names at planning time)      | `pipefail` turned the silent `grep` miss into exit 1 instead of a fake pass                                                                    | Rewrote the checks as bash scripts; re-ran the full round trip                                                                                                                              |
| 4   | npm flagged **fsevents'** install script (a native rebuild)                                                                                                                                                  | npm warning                                                                                                                                    | Verified the prebuilt binary loads, then recorded `deny` (same as esbuild)                                                                                                                  |
| 5   | Guard message said "Refusing to run tests…" when called from the migrate script                                                                                                                              | Reading output                                                                                                                                 | Neutral wording ("…as the test database")                                                                                                                                                   |
| 6   | ESLint `no-unsafe-return`: an untyped query result in the seed test                                                                                                                                          | `npm run lint`                                                                                                                                 | Typed the query (`pool.query<Counts>`)                                                                                                                                                      |
| 7   | The warehouse-filter query plan showed Bitmap Scan + Sort, not an index scan                                                                                                                                 | Reading `EXPLAIN`                                                                                                                              | Not a bug: planner choice on 20 rows. With bitmap scans off it uses `Index Only Scan Backward`. Noted in DECISIONS to re-check at realistic volume                                          |

**Known temporary duplication:** the seed test has its own copy of the transition list and routing rule, because the real functions arrive in Phase 3. Phase 3's done-criteria now includes replacing them.

**Verified by (all on Node v24.23.0):**

- **Migrations:** up → down `--all` → up on **both** `order_tracking` and `order_tracking_test`, with the schema state printed after each step. Down leaves zero tables, no domain, no function, 0 recorded migrations. Re-running `up` is a no-op.
- **All-or-nothing:** 5 valid migrations + 1 broken → runner fails, **zero** tables remain.
- **Guard:** `migrate:test` pointed at the dev DB → refused, exit 1.
- **Seed** run twice: `20 inserted` then `0 inserted, 20 skipped`; counts 3/20/27/68 both times. SQL summary shows all 7 statuses, DAL=TX/OK/LA, VER=AZ/CA/NV, OHI=9 other states.
- **Constraint tests** assert SQLSTATE **and** constraint name: duplicate `external_order_id`, quantity 0 and negative, duplicate SKU, invalid status (orders and events), item for a missing order, NULL `from_status` on a non-initial event, second initial event, no-op event, ON DELETE RESTRICT/CASCADE, idempotency checks.
- **Indexes:** `EXPLAIN` shows `Index Only Scan Backward` with the cursor condition inside `Index Cond`.
- `npm test` 48/48, `typecheck`, `lint`, `build`: all exit 0 with `pipefail`.

---

## Phase 3: Domain logic

**Asked for:** the state machine and warehouse routing as pure functions with full unit tests (all 49 status pairs; every mapped state, the fallback, lowercase input), 100% coverage of `src/domain`, and the seed test switched from its temporary rule copies to the real functions.

**Agent built:** `orderStatus.ts` (frozen transition table, `canTransition` / `assertTransition` / `allowedNextStatuses` / `isTerminal` / `isOrderStatus`, `InvalidTransitionError`), `routing.ts` (`routeWarehouse`, which throws `UnknownStateError` for non-US-state input), `usStates.ts` (50 states + DC); 126 new unit tests; a DB-vs-TypeScript drift test; coverage with an enforced 100% threshold on `src/domain`. The seed now computes warehouses with `routeWarehouse()` and checks every history step with `assertTransition()`.

**Design choices the agent proposed** (in DECISIONS.md section 10): the domain throws domain errors, not HTTP errors; routing rejects unknown states instead of defaulting them to OHI.

**What went wrong or needed checking:**

| #   | Issue                                                                                                                                                  | How it was caught                                           | Outcome                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The coverage table didn't list `src/domain` at all, so the 100% threshold might have been **passing vacuously** (matching zero files)                  | Agent noticed the missing rows instead of trusting "exit 0" | Not a bug: the text reporter hides files at 100%. Confirmed via the JSON summary that all 3 domain files are measured at 100%. Set `skipFull: false` so the table always shows every file |
| 2   | Proving the threshold actually fails a run: the first attempt printed a blank exit code (bash's `PIPESTATUS` in zsh, the same shell mix-up as Phase 2) | Blank output instead of a number                            | Re-ran capturing `$?` directly: **exit 1** with 4 threshold errors when `orderStatus.ts` is untested                                                                                      |
| 3   | `// prettier-ignore` had been placed _after_ the array it was meant to protect                                                                         | Agent re-checked after Prettier ran                         | It worked by accident; moved it to the documented position (before the statement)                                                                                                         |
| 4   | Risk of **tautological tests** (expected values computed from the code under test)                                                                     | Design review before writing tests                          | Expected answers are hand-written from the brief; the seed test now checks consistency with the rules, while the rules are tested against the brief in `test/unit`                        |

**Verified by (all on Node v24.23.0):**

- **All 49 pairs** as named tests: 8 allowed, 41 blocked, each blocked one throwing `InvalidTransitionError` with `from`/`to`; exact error messages checked.
- **Routing:** the 6 mapped states, 11 fallback states (including neighbours of the mapped ones), all 51 codes (3 DAL / 3 VER / 45 OHI), lowercase/whitespace input, and 9 invalid inputs (`ZZ`, `PR`, `AE`, `Texas`…) rejected.
- **Compile-time check:** temporarily adding a `'returned'` status → `tsc` fails with `TS2741: Property 'returned' is missing`; file restored, `tsc` exit 0.
- **Mutation testing (4 deliberate bugs, each caught, exit 1):** allow `packed → cancelled` (4 tests fail); drop AZ from VER (2); remove input normalization (5); `isOrderStatus` using `in` (5: `toString`, `__proto__`…). Source files checksum-identical afterwards.
- **Drift test mutation:** added `returned` to the DB domain in the test DB → drift test fails (exit 1); schema restored with the migrations → passes.
- **Seed regression check:** rebuilt the dev DB from zero and re-seeded with the new code → every order routed to exactly the same warehouse as the old hand-written data (diff empty); counts 3/20/27/68; second run inserts 0.
- `npm test` 174/174, `test:coverage` (src/domain 100% lines/branches/functions/statements), `typecheck`, `lint`, `build`: all exit 0 with `pipefail`.

---

## Phase 4: API

**Asked for:** all endpoints with validation, the standard error format, transactions for transitions, idempotency, cursor pagination and OpenAPI docs; verified by a manual walk-through against the seeded DB. Also: write up row locking, idempotency-in-one-transaction and cursor precision in `LEARNING_NOTES.md` when implemented.

**Agent built:** Zod schemas (requests strict, responses validated) → routes → services (transactions, idempotency, locking) → repositories (all SQL); a central error handler; `withTransaction` helper (the seed now uses it too); pool safety timeouts; Swagger UI at `/docs` generated from the same schemas.

**What went wrong, and how it was caught:**

| #   | Problem                                                                                                                                                                                     | How it was caught                                                               | Fix                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 1   | `Content-Type: text/plain` got a confusing 400 ("expected object, received string") instead of 415: Fastify parses text bodies by default                                                   | Manual walk-through                                                             | Removed the `text/plain` parser → 415 `UNSUPPORTED_MEDIA_TYPE`                               |
| 2   | Missing fields said "Invalid input: expected string, received undefined", e.g. for a `shipToSate` typo                                                                                      | Manual walk-through (reading the actual messages)                               | Per-field messages: "shipToState is required" / "… must be a string"; same for an empty body |
| 3   | **OpenAPI spec had broken `$ref`s**: responses pointed to `#/components/schemas/ErrorResponse`, but `components.schemas` was empty, so Swagger UI couldn't render the error format          | Inspecting `/docs/json` instead of only checking that `/docs` returned 200      | Added `transformObject: jsonSchemaTransformObject`; verified every `$ref` resolves           |
| 4   | **The agent's first race test was wrong:** it expected exactly 1 success from 20 mixed `allocated`/`cancelled` requests, got 2, but `allocated → cancelled` is legal after `allocated` wins | Reading the resulting history (a consistent chain) instead of "fixing" the code | Redesigned the race: 20× `created → allocated` (only one can legally win)                    |
| 5   | Unnecessary type assertion in the error handler (Fastify already types `validationContext`)                                                                                                 | `npm run lint`                                                                  | Removed the cast and the redundant lookup set                                                |
| 6   | Not a bug, a test-design note: the first race run after removing `FOR UPDATE` still showed 1 winner (most likely before `tsx watch` finished reloading); the next runs showed 10            | Ran each scenario several times instead of once                                 | Reported as-is; Phase 5 makes these deterministic integration tests                          |

**My decisions recorded:** replays return the original response snapshot (documented, not "fixed"); unknown warehouse filter is a 400, not an empty list.

**Verified by (all on Node v24.23.0):**

- **Manual curl walk-through** against a freshly seeded DB: every endpoint's happy path and main errors (warehouses; list + filters + lowercase filter; pagination walked 6+6+6+2 = 20 unique, newest first; get/404/non-UUID; create with normalization; replay incl. reordered keys and different case; 422; 409 duplicate, and the same key reusable after a 409; missing key, which wins over a bad body; empty items; quantity 0 + bad state together; case-insensitive duplicate SKU; unknown field; malformed JSON; 415; full transition chain; invalid transitions → 409 with event count and status unchanged; final status; cancel from picked; unknown order; bad `to`; missing `to`; unknown route).
- **Concurrency (each run 3+ times):** same key ×20 → 1 order, 1 fresh + 19 replays; different keys, same `externalOrderId` ×20 → 1× 201, 19× 409; `created → allocated` ×20 → 1× 200, 19× 409, one event.
- **Mutation:** removed `FOR UPDATE` → 10 successes and 10 duplicate events; restored → 1.
- **Cursor precision:** 3 orders in one millisecond: the µs cursor returns all; a Date-based cursor skips 2.
- **Docs:** `/docs` 200; spec lists 6 paths with their response codes, the required `idempotency-key` header, `additionalProperties: false`, limit max/default; every `$ref` resolves.
- **Logs:** 7,001 lines from the walk-through and races, 0 ERROR, 0 responses with status 500; business events carry `reqId`, `orderId`, `from`/`to`.
- **Built server** (`node dist/server.js`): endpoints and `/docs` respond; SIGTERM → exit 0.
- `npm test` 174/174 (existing suite still green), `typecheck`, `lint`, `build`: exit 0. Project-wide line coverage is **43.6%**: the new API code has no automated tests yet; that's Phase 5 (enforced 80%). `src/domain` stays at 100%.
