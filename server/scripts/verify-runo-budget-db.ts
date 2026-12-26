/**
 * Offline security, tamper-resistance, and isolation verifier for helpdesk_runo_live_budget.
 *
 * Accepts RUNO_BUDGET_DATABASE_URL via process-scoped environment only.
 * Never prints credentials or URLs. Runs all mutation checks inside a single
 * rolled-back transaction with SAVEPOINTs (zero committed rows; note PostgreSQL
 * bigserial sequence increments are non-transactional).
 */
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createDatabase } from '../src/db/client.js';
import {
  assertConnectedLiveBudgetDatabase,
  assertLiveBudgetDatabase,
  CANONICAL_RUNO_ACCOUNT_KEY,
} from '../src/runo/budget-db.js';

const EXPECTED_TRIGGERS = [
  'trg_runo_enforce_reservation_timestamp',
  'trg_runo_prevent_cooldown_shorten',
  'trg_runo_prevent_recent_reservation_delete',
].sort();

async function expectSqlState(
  client: pg.PoolClient,
  label: string,
  sql: string,
  params: unknown[],
  expectedCodes: string[],
): Promise<void> {
  await client.query('SAVEPOINT sp_neg');
  try {
    await client.query(sql, params);
    throw new Error(`SECURITY FAILURE [${label}]: statement unexpectedly succeeded.`);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (!code || !expectedCodes.includes(code)) {
      const msg = error instanceof Error ? error.message : 'unknown error';
      throw new Error(`SECURITY FAILURE [${label}]: expected SQLSTATE ${expectedCodes.join('|')}, got ${code ?? 'NONE'} (${msg}).`);
    }
    console.log(`PASS [${label}]: rejected with SQLSTATE ${code}`);
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT sp_neg');
    await client.query('RELEASE SAVEPOINT sp_neg');
  }
}

async function probeConnect(url: URL): Promise<{ connected: boolean; code: string; isHbaReject: boolean }> {
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 2500 });
  try {
    await client.connect();
    return { connected: true, code: 'OK', isHbaReject: false };
  } catch (error) {
    const code = (error as { code?: string }).code ?? 'UNKNOWN';
    const message = error instanceof Error ? error.message : '';
    const isHbaReject = code === '28000' && /pg_hba\.conf/i.test(message);
    return { connected: false, code, isHbaReject };
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Verify the reservations foreign key semantically using PostgreSQL catalogs
 * rather than relying on a Drizzle-generated constraint name.
 *
 * Uses scalar boolean EXISTS(...) to avoid node-postgres returning name[] (from array_agg(attname))
 * as an unparsed string like "{account_key}".
 */
export async function assertReservationsForeignKey(pool: Pick<pg.Pool, 'query'>): Promise<void> {
  const { rows } = await pool.query(`
    SELECT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute src
        ON src.attrelid = c.conrelid
       AND src.attnum = c.conkey[1]
      JOIN pg_catalog.pg_attribute dst
        ON dst.attrelid = c.confrelid
       AND dst.attnum = c.confkey[1]
      WHERE c.contype = 'f'
        AND c.convalidated = true
        AND c.confdeltype = 'c'
        AND c.conrelid = 'public.runo_api_reservations'::regclass
        AND c.confrelid = 'public.runo_api_budget'::regclass
        AND cardinality(c.conkey) = 1
        AND cardinality(c.confkey) = 1
        AND src.attname = 'account_key'
        AND dst.attname = 'account_key'
    ) AS fk_valid
  `);
  if (rows.length !== 1 || (rows[0] as { fk_valid?: unknown })?.fk_valid !== true) {
    throw new Error('SECURITY FAILURE: validated ON DELETE CASCADE FK public.runo_api_reservations(account_key) -> public.runo_api_budget(account_key) is missing.');
  }
}

async function main() {
  const urlStr = process.env.RUNO_BUDGET_DATABASE_URL ?? '';
  const target = assertLiveBudgetDatabase(urlStr);
  const { pool } = createDatabase(urlStr);
  let databases: string[] = [];

  try {
    await assertConnectedLiveBudgetDatabase(pool, urlStr);
    console.log('PASS [target]: helpdesk_runo_live_budget, least-privilege role, and exact 2 tables verified.');

    // Ownership, memberships, PUBLIC privileges, triggers, constraints, index
    const memberships = await pool.query(`
      SELECT r.rolname FROM pg_auth_members m
      JOIN pg_roles r ON r.oid = m.roleid
      JOIN pg_roles u ON u.oid = m.member
      WHERE u.rolname = current_user
    `);
    if (memberships.rowCount !== 0) throw new Error('SECURITY FAILURE: runtime role has unexpected role memberships.');
    console.log('PASS [memberships]: 0 role memberships.');

    const owners = await pool.query(`
      SELECT 'database' AS kind, datname AS name, pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = current_database()
      UNION ALL
      SELECT 'schema', nspname, pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname = 'public'
      UNION ALL
      SELECT 'table', tablename, tableowner FROM pg_tables WHERE schemaname = 'public'
      UNION ALL
      SELECT 'sequence', c.relname, pg_get_userbyid(c.relowner) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S'
      UNION ALL
      SELECT 'function', p.proname, pg_get_userbyid(p.proowner) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'
    `);
    for (const row of owners.rows as { kind: string; name: string; owner: string }[]) {
      if (row.owner !== 'helpdesk_runo_budget_owner') {
        throw new Error(`SECURITY FAILURE: ${row.kind} ${row.name} owned by ${row.owner}, expected helpdesk_runo_budget_owner.`);
      }
    }
    console.log(`PASS [ownership]: all ${owners.rowCount} database/schema/table/sequence/function objects owned by helpdesk_runo_budget_owner.`);

    const triggers = await pool.query(`
      SELECT tgname, tgenabled FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND NOT t.tgisinternal
      ORDER BY tgname
    `);
    const triggerNames = (triggers.rows as { tgname: string; tgenabled: string }[]).map((r) => r.tgname);
    if (
      triggerNames.length !== EXPECTED_TRIGGERS.length ||
      !EXPECTED_TRIGGERS.every((n, i) => triggerNames[i] === n && triggers.rows[i]?.tgenabled === 'O')
    ) {
      throw new Error('SECURITY FAILURE: expected 3 enabled tamper-resistance triggers.');
    }
    console.log('PASS [triggers]: all 3 tamper-resistance triggers enabled.');

    const checks = await pool.query(`
      SELECT conname, contype FROM pg_constraint
      WHERE conrelid IN ('public.runo_api_budget'::regclass, 'public.runo_api_reservations'::regclass)
    `);
    const names = new Set((checks.rows as { conname: string }[]).map((r) => r.conname));
    if (!names.has('runo_api_budget_canonical_key')) {
      throw new Error('SECURITY FAILURE: canonical account_key CHECK constraint missing.');
    }
    await assertReservationsForeignKey(pool);
    console.log('PASS [constraints]: canonical CHECK constraint and validated ON DELETE CASCADE FK verified.');

    const idx = await pool.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'runo_api_reservations_window_idx'`);
    if (idx.rowCount !== 1) throw new Error('SECURITY FAILURE: rolling-window index missing.');
    console.log('PASS [index]: runo_api_reservations_window_idx verified.');

    // Enumerate connectable databases for cross-DB isolation probe
    const dbRes = await pool.query(`SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname`);
    databases = (dbRes.rows as { datname: string }[]).map((r) => r.datname);

    // Transactional negative + positive tests (always rolled back)
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await expectSqlState(client, 'CREATE TABLE', 'CREATE TABLE public.should_fail (id int)', [], ['42501']);
      await expectSqlState(client, 'ALTER TABLE', 'ALTER TABLE public.runo_api_budget ADD COLUMN x int', [], ['42501']);
      await expectSqlState(client, 'DROP TABLE', 'DROP TABLE public.runo_api_reservations', [], ['42501']);
      await expectSqlState(client, 'DROP SCHEMA', 'DROP SCHEMA public', [], ['42501']);
      await expectSqlState(client, 'TRUNCATE', 'TRUNCATE TABLE public.runo_api_reservations', [], ['42501']);
      await expectSqlState(client, 'DISABLE TRIGGER', 'ALTER TABLE public.runo_api_reservations DISABLE TRIGGER ALL', [], ['42501']);
      await expectSqlState(client, 'SET ROLE owner', 'SET ROLE helpdesk_runo_budget_owner', [], ['42501']);
      await expectSqlState(client, 'alternate account_key', `INSERT INTO public.runo_api_budget (account_key) VALUES ('rogue-key')`, [], ['23514']);
      await expectSqlState(client, 'sequence setval', `SELECT setval('public.runo_api_reservations_id_seq', 1)`, [], ['42501']);

      // Positive: canonical insert & FOR UPDATE locking
      await client.query(`INSERT INTO public.runo_api_budget (account_key) VALUES ($1) ON CONFLICT DO NOTHING`, [CANONICAL_RUNO_ACCOUNT_KEY]);
      await client.query(`SELECT account_key FROM public.runo_api_budget WHERE account_key = $1 FOR UPDATE`, [CANONICAL_RUNO_ACCOUNT_KEY]);
      await expectSqlState(client, 'DELETE budget row', `DELETE FROM public.runo_api_budget WHERE account_key = $1`, [CANONICAL_RUNO_ACCOUNT_KEY], ['42501']);

      // Active cooldown set + extension allowed, clear/shorten denied
      await client.query(
        `UPDATE public.runo_api_budget SET cooldown_until = clock_timestamp() + interval '1 hour' WHERE account_key = $1`,
        [CANONICAL_RUNO_ACCOUNT_KEY],
      );
      await expectSqlState(client, 'clear active cooldown', `UPDATE public.runo_api_budget SET cooldown_until = NULL WHERE account_key = $1`, [CANONICAL_RUNO_ACCOUNT_KEY], ['42501']);
      await expectSqlState(client, 'shorten active cooldown', `UPDATE public.runo_api_budget SET cooldown_until = clock_timestamp() + interval '1 minute' WHERE account_key = $1`, [CANONICAL_RUNO_ACCOUNT_KEY], ['42501']);
      await client.query(
        `UPDATE public.runo_api_budget SET cooldown_until = clock_timestamp() + interval '2 hours' WHERE account_key = $1`,
        [CANONICAL_RUNO_ACCOUNT_KEY],
      );
      console.log('PASS [positive]: canonical row insert, FOR UPDATE lock, and active cooldown extension succeeded.');

      // Reservation timestamp checks & negative UPDATE/DELETE
      await expectSqlState(client, 'backdated reservation', `INSERT INTO public.runo_api_reservations (account_key, reserved_at) VALUES ($1, clock_timestamp() - interval '25 hours')`, [CANONICAL_RUNO_ACCOUNT_KEY], ['42501']);
      await expectSqlState(client, 'future reservation', `INSERT INTO public.runo_api_reservations (account_key, reserved_at) VALUES ($1, clock_timestamp() + interval '1 minute')`, [CANONICAL_RUNO_ACCOUNT_KEY], ['42501']);
      await client.query(`INSERT INTO public.runo_api_reservations (account_key, reserved_at) VALUES ($1, clock_timestamp())`, [CANONICAL_RUNO_ACCOUNT_KEY]);
      await expectSqlState(client, 'UPDATE reservation', `UPDATE public.runo_api_reservations SET reserved_at = clock_timestamp() - interval '25 hours' WHERE account_key = $1`, [CANONICAL_RUNO_ACCOUNT_KEY], ['42501']);
      await expectSqlState(client, 'DELETE recent reservation', `DELETE FROM public.runo_api_reservations WHERE account_key = $1`, [CANONICAL_RUNO_ACCOUNT_KEY], ['42501']);
      console.log('PASS [positive]: valid reservation insert succeeded (database-controlled timestamp).');
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }

    const postCounts = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM public.runo_api_budget) AS budget_rows,
        (SELECT count(*)::int FROM public.runo_api_reservations) AS reservation_rows
    `);
    const counts = postCounts.rows[0] as { budget_rows: number; reservation_rows: number };
    if (counts.budget_rows !== 0 || counts.reservation_rows !== 0) {
      throw new Error(`STATE ERROR: expected 0 committed rows after rollback, got budget=${counts.budget_rows}, reservations=${counts.reservation_rows}.`);
    }
    console.log('PASS [clean-state]: 0 budget rows and 0 reservation rows committed after rollback.');
    console.log('NOTE: PostgreSQL bigserial sequence increments are non-transactional and are not rolled back.');
  } finally {
    await pool.end();
  }

  // IPv4 & IPv6 cross-database HBA isolation audit
  const baseUrl = new URL(urlStr);
  for (const host of ['127.0.0.1', '[::1]']) {
    let rejected = 0;
    for (const name of databases.filter((d) => d !== target.databaseName)) {
      const other = new URL(baseUrl);
      other.hostname = host;
      other.pathname = `/${encodeURIComponent(name)}`;
      const res = await probeConnect(other);
      if (res.connected) {
        throw new Error(`ISOLATION FAILURE: ${host} allowed connection to ${name}.`);
      }
      if (!res.isHbaReject) {
        throw new Error(`ISOLATION WARNING: ${host} rejected ${name} with code ${res.code} (not confirmed pg_hba.conf rejection).`);
      }
      rejected++;
    }
    console.log(`PASS [isolation ${host}]: ${rejected} other connectable database(s) rejected by pg_hba.conf.`);
  }
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((error) => {
    console.error(`Runo budget DB verification failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    process.exitCode = 1;
  });
}
