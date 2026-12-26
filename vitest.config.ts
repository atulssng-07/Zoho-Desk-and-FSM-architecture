import { defineConfig } from 'vitest/config';

const UNIT_TESTS = [
  'server/tests/runo-unit.test.ts',
  'server/tests/runo-live-transport.test.ts',
  'server/tests/graph.test.ts',
  'server/tests/sla-clock.test.ts',
];

// Pure unit tests run without PostgreSQL setup/resetDb; DB tests run serially
// against TEST_DATABASE_URL because every test resets the tables first.
export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: UNIT_TESTS,
          testTimeout: 20_000,
        },
      },
      {
        test: {
          name: 'db',
          include: ['server/tests/**/*.test.ts'],
          exclude: UNIT_TESTS,
          globalSetup: ['server/tests/global-setup.ts'],
          setupFiles: ['server/tests/setup.ts'],
          fileParallelism: false,
          testTimeout: 20_000,
        },
      },
    ],
  },
});
