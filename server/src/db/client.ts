import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;

export type Database = { pool: pg.Pool; db: Db };

export function createDatabase(url: string): Database {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return { pool, db: drizzle(pool, { schema }) };
}

/** Apply any SQL migrations in drizzle/ that have not run yet. */
export async function runMigrations(db: Db, migrationsFolder = 'drizzle'): Promise<void> {
  await migrate(db, { migrationsFolder });
}
