/** Read-only post-migration check for the dedicated Phase 2 test database. */
import { createDatabase } from '../src/db/client.js';
import { TEST_DATABASE_URL, assertConnectedTestDatabase, assertTestDatabase } from './test-db.js';

async function main() {
  assertTestDatabase(TEST_DATABASE_URL);
  const { pool } = createDatabase(TEST_DATABASE_URL);
  try {
    await assertConnectedTestDatabase(pool);
    const [migrations, tables, grants] = await Promise.all([
      pool.query('select count(*)::int as count from drizzle.__drizzle_migrations'),
      pool.query("select count(*)::int as count from pg_tables where schemaname = 'public' and tablename like 'runo_%'"),
      pool.query("select count(*)::int as count from doc_permissions where doctype = 'Call Management'"),
    ]);
    const counts = [migrations.rows[0]?.count, tables.rows[0]?.count, grants.rows[0]?.count];
    if (counts[0] !== 43 || counts[1] !== 5 || counts[2] !== 0) throw new Error('Unexpected migration state.');
    console.log(`Migration state verified: ${counts[0]} migrations, ${counts[1]} Runo tables, ${counts[2]} Call Management grants.`);
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error('Runo post-migration verification failed.');
  process.exitCode = 1;
});
