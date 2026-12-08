import type pg from 'pg';
import { loadDotEnv } from '../../src/config.js';
import { createPool } from '../../src/db/pool.js';
import { assertTestDatabaseUrl } from '../../src/db/testDatabase.js';

export function testDatabaseUrl(): string {
  loadDotEnv();
  return assertTestDatabaseUrl(process.env.TEST_DATABASE_URL);
}

export function createTestPool(): pg.Pool {
  return createPool(testDatabaseUrl());
}

/** Empties every table (but keeps the schema), so each test starts from a known state. */
export async function resetDatabase(pool: pg.Pool): Promise<void> {
  await pool.query(
    'TRUNCATE idempotency_keys, order_events, order_items, orders, warehouses RESTART IDENTITY CASCADE',
  );
}
