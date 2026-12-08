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

    // `npm run test:coverage`. Thresholds FAIL the run, so coverage can't silently drop.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // server.ts is the process entry point (listen + signal handlers); it is
      // exercised by the manual run/SIGTERM checks, not by unit tests.
      exclude: ['src/server.ts'],
      // skipFull: false = list every file, even those at 100% (the default hides them).
      reporter: [['text', { skipFull: false }], 'html'],
      thresholds: {
        // The business rules must be fully tested.
        'src/domain/**': { lines: 100, branches: 100, functions: 100, statements: 100 },
        // Project-wide 80% line threshold is added in Phase 5, once the API exists.
      },
    },
  },
});
