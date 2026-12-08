import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Applies migrations to the test database once, before any test file runs.
    globalSetup: ['test/globalSetup.ts'],
    // Integration tests share one test database, so run test files one at a time
    // to stop them from seeing each other's rows.
    fileParallelism: false,
    env: { NODE_ENV: 'test' },
  },
});
