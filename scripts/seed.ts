/** npm run seed: loads sample warehouses and orders into the dev database. Safe to re-run. */
import { loadConfig, loadDotEnv } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { seedDatabase } from './seed-data.js';

loadDotEnv();
const pool = createPool(loadConfig().DATABASE_URL);
try {
  const r = await seedDatabase(pool);
  console.log(
    `Seed complete: ${r.warehouses} warehouses upserted, ` +
      `${r.ordersInserted} orders inserted, ${r.ordersSkipped} already existed (skipped).`,
  );
} catch (err) {
  console.error('Seed failed, nothing was written:', (err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
