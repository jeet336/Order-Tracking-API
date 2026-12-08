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
