import { defineConfig } from 'vitest/config';

// Pure fixture tests: deliberately no global database setup or external polling.
export default defineConfig({ test: { include: ['server/tests/runo-unit.test.ts', 'server/tests/runo-live-transport.test.ts'] } });
