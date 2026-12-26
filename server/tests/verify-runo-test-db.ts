/** Read-only preflight. Run with an ignored .env containing only TEST_DATABASE_URL. */
import pg from 'pg';
import { createDatabase } from '../src/db/client.js';
import { TEST_DATABASE_URL, assertConnectedTestDatabase, assertTestDatabase } from './test-db.js';

async function probe(url: URL): Promise<{ connected: boolean; code?: string }> {
  const client = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    return { connected: true };
  } catch (error) {
    return { connected: false, code: (error as { code?: string }).code ?? 'UNKNOWN' };
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main() {
  const target = assertTestDatabase(TEST_DATABASE_URL);
  if (target.databaseName !== 'helpdesk_runo_phase2_test' || target.host !== '127.0.0.1' || target.port !== 5432) {
    throw new Error('Dedicated worktree test target is not configured.');
  }
  const url = new URL(TEST_DATABASE_URL);
  const { pool } = createDatabase(TEST_DATABASE_URL);
  let databases: string[];
  try {
    await assertConnectedTestDatabase(pool);
    const result = await pool.query(`select datname from pg_database where datallowconn and not datistemplate order by datname`);
    databases = result.rows.map((row: { datname: string }) => row.datname);
    if (!databases.includes('postgres') || databases.length < 2) {
      throw new Error('Could not enumerate non-target database isolation checks.');
    }
    console.log('Target verified: helpdesk_runo_phase2_test; role and owner match; 127.0.0.1:5432; no elevated role attributes.');
  } finally {
    await pool.end();
  }

  let denied = 0;
  for (const name of databases.filter((name) => name !== 'helpdesk_runo_phase2_test')) {
    const other = new URL(url);
    other.pathname = `/${encodeURIComponent(name)}`;
    const result = await probe(other);
    if (result.connected || !['28000', '42501'].includes(result.code ?? '')) {
      throw new Error(`Isolation check failed for another database (${name}; code ${result.code ?? 'CONNECTED'}).`);
    }
    denied++;
  }
  console.log(`IPv4 isolation verified: ${denied} other connectable database(s) rejected by access rules.`);

  const ipv6 = new URL(url);
  ipv6.hostname = '[::1]';
  const ipv6Target = await probe(ipv6);
  if (['ECONNREFUSED', 'ENETUNREACH', 'EADDRNOTAVAIL'].includes(ipv6Target.code ?? '')) {
    console.log('IPv6 loopback PostgreSQL listener unavailable.');
    return;
  }
  if (!ipv6Target.connected && !['28000', '42501'].includes(ipv6Target.code ?? '')) {
    throw new Error(`Unexpected IPv6 target authentication result (${ipv6Target.code ?? 'UNKNOWN'}).`);
  }
  let ipv6Denied = 0;
  for (const name of databases.filter((name) => name !== 'helpdesk_runo_phase2_test')) {
    const other = new URL(ipv6);
    other.pathname = `/${encodeURIComponent(name)}`;
    const result = await probe(other);
    if (result.connected || !['28000', '42501'].includes(result.code ?? '')) {
      throw new Error(`IPv6 isolation check failed for another database (${name}; code ${result.code ?? 'CONNECTED'}).`);
    }
    ipv6Denied++;
  }
  console.log(`IPv6 isolation verified: target ${ipv6Target.connected ? 'accessible' : 'blocked'}; ${ipv6Denied} other database(s) rejected.`);
}

main().catch((error) => {
  // Never print driver errors: they can contain a connection string or PII.
  const code = (error as { code?: string }).code;
  console.error(`Runo test database preflight failed${code ? ` (${code})` : ''}; no migration or test setup was authorized.`);
  process.exitCode = 1;
});
