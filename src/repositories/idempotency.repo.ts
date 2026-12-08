import type { Queryable } from '../db/queryable.js';

export interface StoredResponse {
  requestHash: string;
  responseStatus: number | null;
  responseBody: unknown;
}

/**
 * Tries to claim `key` for this request. Returns true if this request now owns it.
 *
 * If another transaction has inserted the same key but not committed yet,
 * Postgres makes this INSERT WAIT until that transaction finishes:
 * - it commits → ON CONFLICT DO NOTHING → false (the caller replays its response)
 * - it rolls back → our insert goes through → true
 * That waiting is what makes two simultaneous retries safe.
 */
export async function claimKey(db: Queryable, key: string, requestHash: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO idempotency_keys (key, request_hash) VALUES ($1, $2)
     ON CONFLICT (key) DO NOTHING`,
    [key, requestHash],
  );
  return rowCount === 1;
}

export async function findKey(db: Queryable, key: string): Promise<StoredResponse | undefined> {
  const { rows } = await db.query<{
    request_hash: string;
    response_status: number | null;
    response_body: unknown;
  }>('SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE key = $1', [
    key,
  ]);
  const row = rows[0];
  return row
    ? {
        requestHash: row.request_hash,
        responseStatus: row.response_status,
        responseBody: row.response_body,
      }
    : undefined;
}

export async function saveResponse(
  db: Queryable,
  key: string,
  status: number,
  body: unknown,
): Promise<void> {
  await db.query(
    'UPDATE idempotency_keys SET response_status = $2, response_body = $3 WHERE key = $1',
    [key, status, JSON.stringify(body)],
  );
}
