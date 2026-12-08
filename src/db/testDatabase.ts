/**
 * Safety guard: tests and `migrate:test` wipe and rebuild tables, so they must
 * never point at a real database. Only a database whose name ends in "_test"
 * is accepted.
 */
export function assertTestDatabaseUrl(url: string | undefined): string {
  if (!url) {
    throw new Error('TEST_DATABASE_URL is not set. Copy .env.example to .env, or export it.');
  }
  const dbName = decodeURIComponent(new URL(url).pathname.replace(/^\//, ''));
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to use database "${dbName}" as the test database: its name must end in "_test".`,
    );
  }
  return url;
}
