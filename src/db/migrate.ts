import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

// Resolves to <project>/migrations from both src/db (tsx) and dist/db (built).
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations', import.meta.url));

export interface MigrateOptions {
  databaseUrl: string;
  direction: 'up' | 'down';
  /** How many migrations to apply/revert. Default: all for up, 1 for down. */
  count?: number;
  log?: (message: string) => void;
}

/** Runs the SQL migrations. Returns the names of the migrations that ran. */
export async function migrate({
  databaseUrl,
  direction,
  count,
  log = () => {},
}: MigrateOptions): Promise<string[]> {
  const ran = await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction,
    count: count ?? (direction === 'up' ? Infinity : 1),
    migrationsTable: 'pgmigrations',
    // All pending migrations run in ONE transaction: either they all apply or none do.
    singleTransaction: true,
    // Refuse to run if a migration file was added with an older timestamp than one
    // already applied (usually a merge mistake).
    checkOrder: true,
    log,
  });
  return ran.map((m) => m.name);
}
