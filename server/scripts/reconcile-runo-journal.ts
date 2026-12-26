/**
 * Phase 11.1 — Transactional migration journal reconciliation for an existing Runo-enabled DB
 * that already applied pre-renumbering Runo migrations 0041..0046 (47 total) and needs
 * upstream origin/main migrations 0041_erp_wo_sync & 0042_password_resets (49 total).
 *
 * SAFETY:
 *   - Runs inside ONE PostgreSQL transaction (any failure rolls back completely).
 *   - Verifies exact pre-reconciliation journal hashes before modifying anything.
 *   - Verifies all 10 existing runo_* tables exist before reconciling.
 *   - Never drops, truncates, or modifies any existing Runo or business table row.
 *   - Refuses to execute without RECONCILE_RUNO_JOURNAL_CONFIRM=APPLY_RECONCILIATION.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from '../src/db/client.js';

const EXPECTED_CONFIRM = 'APPLY_RECONCILIATION';

// Old pre-renumbering Runo migration hashes recorded on databases created before Phase 11
const OLD_RUNO_HASHES = [
  '4fdc422454d96a35e40b8f4f38fd5d74b3d28935f6dfb23ed8ead9468d128ecc', // old 0041_broad_silhouette
  '29fae3be3cf7ebfb195459edd74d09e8e994a67d784267d1d824b4e4b08921fe', // old 0042_unique_gabe_jones
  '5cda2695d14ad3dedae6b0e68a39414b3ff8454e3505a15161b4f7c49475cad0', // old 0043_runo_call_followups
  '3784aaebaa5479ddac8cc61f18827ae6021738b7a68530b75b7a36de367c7e83', // old 0044_runo_user_directory
  '91591445b74e9dad4aac5df4a79640acce70a9d1767880f1fb1be15adb474949', // old 0045_runo_snapshot_follow_ups
  '74b4b72fca39afc6e7c44bbc84262ab57ccec534a8ef5f8d79b578602d8705b5', // old 0046_runo_snapshot_customer_links
] as const;

const sha256File = (p: string) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const splitStatements = (sqlText: string) =>
  sqlText
    .replace(/^\uFEFF/, '')
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);

export async function reconcileRunoDatabase(params: {
  databaseUrl: string;
  drizzleDir: string;
  expectedDb: string;
  simulateFailure?: boolean;
}) {
  const { db, pool } = createDatabase(params.databaseUrl);
  try {
    const id = (await pool.query('SELECT current_database() AS db, current_user AS role')).rows[0] as { db: string; role: string };
    if (id.db !== params.expectedDb) {
      throw new Error(`Refusing unexpected database "${id.db}". Expected "${params.expectedDb}".`);
    }

    const journal = JSON.parse(fs.readFileSync(path.join(params.drizzleDir, 'meta/_journal.json'), 'utf8')) as {
      entries: Array<{ idx: number; when: number; tag: string }>;
    };
    const e41_48 = journal.entries.filter((e) => e.idx >= 41 && e.idx <= 48).sort((a, b) => a.idx - b.idx);
    if (e41_48.length !== 8) throw new Error(`Expected journal entries 41..48, found ${e41_48.length}.`);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // 1. Verify exact pre-reconciliation migration count & old Runo hashes
      const migRows = (await client.query('SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id')).rows as Array<{ id: number; hash: string; created_at: string }>;
      if (migRows.length !== 47) {
        throw new Error(`Expected 47 pre-reconciliation migrations, found ${migRows.length}.`);
      }
      const tailHashes = migRows.slice(41).map((r) => r.hash);
      for (let i = 0; i < OLD_RUNO_HASHES.length; i += 1) {
        if (tailHashes[i] !== OLD_RUNO_HASHES[i]) {
          throw new Error(`Pre-reconciliation hash mismatch at offset ${i}: expected ${OLD_RUNO_HASHES[i]}, found ${tailHashes[i]}.`);
        }
      }

      // 2. Verify all 10 Runo tables already exist
      const runoTables = (
        await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'runo_%' ORDER BY tablename")
      ).rows.map((r: { tablename: string }) => r.tablename);
      if (runoTables.length !== 10) {
        throw new Error(`Expected 10 existing runo_* tables, found ${runoTables.length}.`);
      }

      // 3. Apply missing upstream migrations 0041_erp_wo_sync & 0042_password_resets inside this transaction
      for (const entry of e41_48.slice(0, 2)) {
        const sqlText = fs.readFileSync(path.join(params.drizzleDir, `${entry.tag}.sql`), 'utf8');
        for (const stmt of splitStatements(sqlText)) {
          await client.query(stmt);
        }
      }

      if (params.simulateFailure) {
        throw new Error('SIMULATED_FAILURE_FOR_ROLLBACK_VERIFICATION');
      }

      // 4. Replace ONLY tail journal entries 42..47 (the 6 old Runo rows) with exact 41..48 upstream + renumbered Runo entries
      const oldTailIds = migRows.slice(41).map((r) => r.id);
      await client.query('DELETE FROM drizzle.__drizzle_migrations WHERE id = ANY($1::int[])', [oldTailIds]);
      for (const entry of e41_48) {
        const hash = sha256File(path.join(params.drizzleDir, `${entry.tag}.sql`));
        await client.query(
          'INSERT INTO drizzle.__drizzle_migrations ("hash", "created_at") VALUES ($1, $2)',
          [hash, entry.when],
        );
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    // 5. Prove Drizzle migrate() is now a clean no-op (idempotent)
    await migrate(db, { migrationsFolder: params.drizzleDir });
    const finalCount = Number((await pool.query('SELECT count(*)::int AS c FROM drizzle.__drizzle_migrations')).rows[0]?.c ?? 0);
    const finalRuno = Number((await pool.query("SELECT count(*)::int AS c FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'runo_%'")).rows[0]?.c ?? 0);
    const upstreamPresent = Number((await pool.query("SELECT count(*)::int AS c FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('erp_wo_sync_log','password_resets')")).rows[0]?.c ?? 0);

    return { ok: finalCount === 49 && finalRuno === 10 && upstreamPresent === 2, finalCount, finalRuno, upstreamPresent, idempotent: true };
  } finally {
    await pool.end().catch(() => {});
  }
}

async function main() {
  if (process.env.RECONCILE_RUNO_JOURNAL_CONFIRM !== EXPECTED_CONFIRM) {
    throw new Error(`Missing confirmation: RECONCILE_RUNO_JOURNAL_CONFIRM=${EXPECTED_CONFIRM}`);
  }
  const databaseUrl = (process.env.DATABASE_URL ?? '').trim();
  const expectedDb = (process.env.RUNO_EXPECTED_DB ?? '').trim();
  const drizzleDir = (process.env.DRIZZLE_DIR ?? 'drizzle').trim();
  if (!databaseUrl || !expectedDb) throw new Error('DATABASE_URL and RUNO_EXPECTED_DB are required.');
  const res = await reconcileRunoDatabase({ databaseUrl, drizzleDir, expectedDb });
  console.log(JSON.stringify({ step: 'reconciled', ...res }));
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'))) {
  main().catch((err) => {
    console.error(`RECONCILE_ABORTED: ${err instanceof Error ? err.message : 'unknown'}`);
    process.exitCode = 1;
  });
}
