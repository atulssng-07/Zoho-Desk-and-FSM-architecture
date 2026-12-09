/** npm run db:migrate  (Docker runs this on every start; safe to repeat) */
import { loadConfig } from '../config.js';
import { createDatabase, runMigrations } from '../db/client.js';

const { db, pool } = createDatabase(loadConfig().databaseUrl);
try {
  await runMigrations(db);
  console.log('Database is up to date.');
} finally {
  await pool.end();
}
