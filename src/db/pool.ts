import pg from 'pg';

/**
 * A pool keeps a few open connections and lends them out per query, which is much
 * faster than opening a new connection for every request.
 */
export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({
    connectionString,
    max: 10,
    // Fail fast instead of hanging forever when the database is unreachable.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // Server-side safety limits, so one stuck query or lock can't hang a request
    // (and hold a pooled connection) forever:
    statement_timeout: 10_000, // any single statement
    lock_timeout: 5_000, // waiting for a row lock, e.g. SELECT ... FOR UPDATE
    idle_in_transaction_session_timeout: 30_000, // a transaction left open by a bug
  });
}
