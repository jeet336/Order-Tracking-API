import type pg from 'pg';

/**
 * Anything that can run a query: the pool (one-off queries) or a client checked
 * out for a transaction. Repositories accept either, so the same function works
 * inside and outside a transaction.
 */
export interface Queryable {
  query<R extends pg.QueryResultRow>(text: string, values?: unknown[]): Promise<pg.QueryResult<R>>;
}
