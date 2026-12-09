import { defineConfig } from 'vitest/config';

// Tests run against a real PostgreSQL test database (TEST_DATABASE_URL),
// one file at a time, because every test empties the tables first.
export default defineConfig({
  test: {
    include: ['server/tests/**/*.test.ts'],
    globalSetup: ['server/tests/global-setup.ts'],
    setupFiles: ['server/tests/setup.ts'],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
