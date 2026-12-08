import { describe, expect, it } from 'vitest';
import { assertTestDatabaseUrl } from '../../src/db/testDatabase.js';

// The guard that stops tests from wiping a real database deserves its own tests.
describe('assertTestDatabaseUrl', () => {
  it('accepts a database whose name ends in _test', () => {
    const url = 'postgres://u:p@localhost:5432/order_tracking_test';
    expect(assertTestDatabaseUrl(url)).toBe(url);
  });

  it('rejects the development database', () => {
    expect(() => assertTestDatabaseUrl('postgres://u:p@localhost:5432/order_tracking')).toThrow(
      /Refusing to use database "order_tracking" as the test database/,
    );
  });

  it('rejects a name that only contains _test in the middle', () => {
    expect(() => assertTestDatabaseUrl('postgres://u:p@localhost/my_test_db')).toThrow(/Refusing/);
  });

  it('is not fooled by _test in the query string', () => {
    expect(() =>
      assertTestDatabaseUrl('postgres://u:p@localhost/order_tracking?application_name=x_test'),
    ).toThrow(/Refusing/);
  });

  it('explains what to do when TEST_DATABASE_URL is missing', () => {
    expect(() => assertTestDatabaseUrl(undefined)).toThrow(/TEST_DATABASE_URL is not set/);
  });
});
