/**
 * Down migrations are easy to get wrong and rarely run, until the day a deploy
 * has to be rolled back. This runs every migration down and back up on each test run.
 */
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/db/migrate.js';
import { createTestPool, testDatabaseUrl } from '../helpers/testDb.js';

const TABLES = ['idempotency_keys', 'order_events', 'order_items', 'orders', 'warehouses'];

let pool: pg.Pool;

async function schema() {
  const { rows } = await pool.query<{
    tables: string[] | null;
    has_domain: boolean;
    has_fn: boolean;
  }>(`
    SELECT
      (SELECT array_agg(tablename::text ORDER BY tablename) FROM pg_tables
        WHERE schemaname = 'public' AND tablename <> 'pgmigrations') AS tables,
      EXISTS (SELECT 1 FROM pg_type WHERE typname = 'order_status') AS has_domain,
      EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'set_updated_at') AS has_fn`);
  return rows[0]!;
}

beforeAll(() => {
  pool = createTestPool();
});
afterAll(async () => {
  // Always leave the schema fully migrated for the other test files.
  await migrate({ databaseUrl: testDatabaseUrl(), direction: 'up' });
  await pool.end();
});

describe('migrations', () => {
  it('up is a no-op when everything is already applied', async () => {
    expect(await migrate({ databaseUrl: testDatabaseUrl(), direction: 'up' })).toEqual([]);
  });

  it('down --all removes every table, the status domain and the trigger function', async () => {
    const reverted = await migrate({
      databaseUrl: testDatabaseUrl(),
      direction: 'down',
      count: Infinity,
    });

    expect(reverted).toHaveLength(5);
    expect(await schema()).toEqual({ tables: null, has_domain: false, has_fn: false });
  });

  it('up again recreates everything', async () => {
    const applied = await migrate({ databaseUrl: testDatabaseUrl(), direction: 'up' });

    expect(applied).toHaveLength(5);
    expect(await schema()).toEqual({ tables: TABLES, has_domain: true, has_fn: true });
  });
});
