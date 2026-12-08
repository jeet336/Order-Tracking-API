import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Integration tests share one test database, so run test files one at a time
    // to stop them from seeing each other's rows.
    fileParallelism: false,
    env: { NODE_ENV: 'test' },
  },
});
