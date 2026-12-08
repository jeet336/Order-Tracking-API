import { readFileSync } from 'node:fs';
import { migrate } from '../src/db/migrate.js';
import { testDatabaseUrl } from './helpers/testDb.js';

/**
 * Refuse to run tests on an older Node than .nvmrc says: a green run on the
 * wrong runtime proves nothing about the one we deploy.
 */
function assertNodeVersion(): void {
  const required = Number(readFileSync('.nvmrc', 'utf8').trim());
  const actual = Number(process.versions.node.split('.')[0]);
  if (actual < required) {
    throw new Error(
      `Tests require Node ${required}+ (.nvmrc) but are running on ${process.version}. Run "nvm use".`,
    );
  }
}

/** Runs once before the whole test suite. */
export async function setup(): Promise<void> {
  assertNodeVersion();
  // Bring the test database schema up to date.
  await migrate({ databaseUrl: testDatabaseUrl(), direction: 'up' });
}
