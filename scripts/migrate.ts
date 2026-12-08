/**
 * npm run migrate                      apply all pending migrations (dev DB)
 * npm run migrate -- down              revert the last migration
 * npm run migrate -- down --all        revert everything (back to an empty schema)
 * npm run migrate -- up --count 2      apply the next 2
 * npm run migrate:test [-- ...]        same commands, against TEST_DATABASE_URL
 */
import { parseArgs } from 'node:util';
import { loadConfig, loadDotEnv } from '../src/config.js';
import { migrate } from '../src/db/migrate.js';
import { assertTestDatabaseUrl } from '../src/db/testDatabase.js';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    test: { type: 'boolean', default: false },
    all: { type: 'boolean', default: false },
    count: { type: 'string' },
  },
});

const direction = positionals[0] ?? 'up';
if (direction !== 'up' && direction !== 'down') {
  console.error(`Unknown direction "${direction}". Use "up" or "down".`);
  process.exit(1);
}

let count: number | undefined;
if (values.all) count = Infinity;
else if (values.count !== undefined) {
  count = Number(values.count);
  if (!Number.isInteger(count) || count < 1) {
    console.error(`--count must be a positive integer, got "${values.count}".`);
    process.exit(1);
  }
}

loadDotEnv();
let databaseUrl: string;
try {
  databaseUrl = values.test
    ? assertTestDatabaseUrl(process.env.TEST_DATABASE_URL)
    : loadConfig().DATABASE_URL;
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const dbName = new URL(databaseUrl).pathname.slice(1);
console.log(`Migrating ${direction} on database "${dbName}"...`);
try {
  const ran = await migrate({ databaseUrl, direction, count, log: (m) => console.log(m) });
  console.log(
    ran.length === 0
      ? 'Nothing to migrate.'
      : `Done: ${ran.length} migration(s) ${direction === 'up' ? 'applied' : 'reverted'}.`,
  );
} catch (err) {
  console.error('Migration failed, nothing was changed:', (err as Error).message);
  process.exit(1);
}
