import { afterAll, beforeEach } from 'vitest';
import { pool, resetDb } from './helpers.js';

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await pool.end();
});
