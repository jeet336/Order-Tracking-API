import type pg from 'pg';

/**
 * Runs `fn` inside BEGIN ... COMMIT on ONE pooled connection.
 * Any error rolls everything back and is re-thrown.
 *
 * Why one connection: a transaction lives on a single connection. Calling
 * pool.query('BEGIN') and then pool.query('INSERT ...') could use two different
 * connections, and the INSERT would not be in the transaction at all.
 */
export async function withTransaction<T>(
  pool: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let brokenConnection: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      // The connection itself is broken: don't hand it back to the pool for reuse.
      brokenConnection = rollbackErr as Error;
    }
    throw err;
  } finally {
    // release(error) destroys the connection instead of returning it to the pool.
    client.release(brokenConnection);
  }
}
