import pg from 'pg';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? '';

/** Shared guard: require an explicitly named, restricted, self-owned isolated test database. */
export function assertTestDatabase(url: string) {
  if (!url) throw new Error('TEST_DATABASE_URL is required for database tests.');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('TEST_DATABASE_URL is invalid.');
  }
  const databaseName = decodeURIComponent(parsed.pathname.slice(1));
  const roleName = decodeURIComponent(parsed.username);
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    !parsed.hostname ||
    !/^helpdesk_[a-z0-9_]+_test$/.test(databaseName) ||
    roleName !== databaseName ||
    !parsed.password || parsed.search || parsed.hash
  ) {
    throw new Error('TEST_DATABASE_URL must identify a dedicated self-owned restricted HelpDesk test database and role.');
  }
  return { databaseName, roleName, host: parsed.hostname.replace(/^\[|\]$/g, ''), port: Number(parsed.port || '5432') };
}

/** Check the connected server and role before any schema-dropping setup runs. */
export async function assertConnectedTestDatabase(pool: pg.Pool, url = TEST_DATABASE_URL) {
  const expected = assertTestDatabase(url);
  const { rows } = await pool.query(`
    select current_database() as database_name, current_user as role_name,
      host(inet_server_addr()) as server_host, inet_server_port() as server_port,
      (select pg_get_userbyid(datdba) from pg_database where datname = current_database()) as owner_name,
      r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls
    from pg_roles r where r.rolname = current_user
  `);
  const row = rows[0];
  if (
    rows.length !== 1 || row.database_name !== expected.databaseName || row.role_name !== expected.roleName ||
    row.owner_name !== expected.roleName || !row.server_host || row.server_port !== expected.port ||
    (/^(?:\d+\.\d+\.\d+\.\d+|[0-9a-f:]+)$/i.test(expected.host) && row.server_host !== expected.host) ||
    row.rolsuper || row.rolcreatedb || row.rolcreaterole || row.rolreplication || row.rolbypassrls
  ) {
    throw new Error('Connected PostgreSQL target or restricted role verification failed.');
  }
  // A restricted owner must not be able to enter another database on the configured host.
  const databases = await pool.query('select datname from pg_database where datallowconn and not datistemplate and datname <> $1', [expected.databaseName]);
  for (const { datname } of databases.rows as { datname: string }[]) {
    const other = new URL(url);
    other.pathname = `/${encodeURIComponent(datname)}`;
    const probe = new pg.Client({ connectionString: other.toString(), connectionTimeoutMillis: 2000 });
    try {
      await probe.connect();
      throw new Error('Dedicated test role can connect to another database.');
    } catch (error) {
      if (!['28000', '42501'].includes((error as { code?: string }).code ?? '')) {
        throw new Error('Test database cross-database isolation verification failed.');
      }
    } finally {
      await probe.end().catch(() => {});
    }
  }
}
