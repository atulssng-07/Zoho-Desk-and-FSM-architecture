import pg from 'pg';

export const CANONICAL_RUNO_ACCOUNT_KEY = 'dreamzcraft-runo-company';
export const REQUIRED_BUDGET_DB_NAME = 'helpdesk_runo_live_budget';
export const REQUIRED_BUDGET_TABLES = ['runo_api_budget', 'runo_api_reservations'] as const;

const DISALLOWED_ROLES = new Set(['postgres', 'helpdesk', 'root', 'admin', 'superuser']);

export type BudgetDbTarget = {
  databaseName: string;
  roleName: string;
  host: string;
  port: number;
};

/**
 * Validate RUNO_BUDGET_DATABASE_URL without exposing credentials.
 * Strictly requires the dedicated persistent non-test, non-production budget DB.
 */
export function assertLiveBudgetDatabase(url: string): BudgetDbTarget {
  if (!url || !url.trim()) {
    throw new Error('RUNO_BUDGET_DATABASE_URL is required for persistent live quota accounting.');
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('RUNO_BUDGET_DATABASE_URL is invalid.');
  }
  const databaseName = decodeURIComponent(parsed.pathname.slice(1));
  const roleName = decodeURIComponent(parsed.username);
  if (
    !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    !parsed.hostname ||
    !parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('RUNO_BUDGET_DATABASE_URL must be a plain PostgreSQL URL with explicit credentials.');
  }
  if (databaseName.endsWith('_test')) {
    throw new Error('Refusing to use a test database for persistent live Runo quota accounting.');
  }
  if (databaseName !== REQUIRED_BUDGET_DB_NAME) {
    throw new Error(`RUNO_BUDGET_DATABASE_URL must target the dedicated "${REQUIRED_BUDGET_DB_NAME}" database.`);
  }
  if (!roleName || roleName === databaseName || DISALLOWED_ROLES.has(roleName.toLowerCase())) {
    throw new Error('RUNO_BUDGET_DATABASE_URL must use a dedicated least-privilege runtime role.');
  }
  return {
    databaseName,
    roleName,
    host: parsed.hostname.replace(/^\[|\]$/g, ''),
    port: Number(parsed.port || '5432'),
  };
}

/**
 * Verify the connected PostgreSQL database is the isolated, least-privilege live budget store
 * containing only the quota-accounting tables (no business tables).
 */
export async function assertConnectedLiveBudgetDatabase(pool: pg.Pool, url: string): Promise<void> {
  const expected = assertLiveBudgetDatabase(url);
  const { rows } = await pool.query(`
    SELECT current_database() AS database_name, current_user AS role_name,
      inet_server_port() AS server_port,
      r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls
    FROM pg_roles r WHERE r.rolname = current_user
  `);
  const row = rows[0];
  if (
    rows.length !== 1 ||
    row.database_name !== expected.databaseName ||
    row.role_name !== expected.roleName ||
    row.server_port !== expected.port ||
    row.rolsuper || row.rolcreatedb || row.rolcreaterole || row.rolreplication || row.rolbypassrls
  ) {
    throw new Error('Connected live budget database or least-privilege role verification failed.');
  }
  const tablesResult = await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const tableNames = (tablesResult.rows as { tablename: string }[]).map((t) => t.tablename);
  const expectedSorted = [...REQUIRED_BUDGET_TABLES].sort();
  if (
    tableNames.length !== expectedSorted.length ||
    !expectedSorted.every((name, idx) => tableNames[idx] === name)
  ) {
    throw new Error('Live budget database schema must contain only runo_api_budget and runo_api_reservations.');
  }
}
