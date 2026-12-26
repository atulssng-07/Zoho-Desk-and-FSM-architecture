/**
 * Runs once before all tests: rebuilds the test database from the
 * migrations, so tests always see exactly what production gets.
 */
import { createDatabase, runMigrations } from '../src/db/client.js';
import { TEST_DATABASE_URL, assertConnectedTestDatabase, assertTestDatabase } from './test-db.js';

export default async function setup() {
  assertTestDatabase(TEST_DATABASE_URL);
  const { db, pool } = createDatabase(TEST_DATABASE_URL);
  try {
    await assertConnectedTestDatabase(pool);
    await pool.query('drop schema if exists public cascade; drop schema if exists drizzle cascade; drop schema if exists seed cascade; create schema public;');
    await runMigrations(db);
    // Keep the starting roles and permissions, so every test can start from them
    await pool.query('create schema seed; create table seed.roles as select * from roles; create table seed.doc_permissions as select * from doc_permissions; create table seed.select_options as select * from select_options; create table seed.app_settings as select * from app_settings; create table seed.email_templates as select * from email_templates; create table seed.permission_levels as select * from permission_levels; create table seed.permission_level_fields as select * from permission_level_fields;');
  } finally {
    await pool.end();
  }
}
