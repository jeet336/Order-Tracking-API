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
  });
}
