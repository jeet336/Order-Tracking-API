import type pg from 'pg';
import { loadDotEnv } from '../../src/config.js';
import { createPool } from '../../src/db/pool.js';

/**
 * Safety guard: tests wipe tables, so they must never point at a real database.
 * Only a database whose name ends in "_test" is accepted.
 */
export function assertTestDatabaseUrl(url: string | undefined): string {
  if (!url) {
    throw new Error('TEST_DATABASE_URL is not set. Copy .env.example to .env, or export it.');
  }
  const dbName = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run tests against database "${dbName}": its name must end in "_test".`,
    );
  }
  return url;
}

export function createTestPool(): pg.Pool {
  loadDotEnv();
  return createPool(assertTestDatabaseUrl(process.env.TEST_DATABASE_URL));
}
