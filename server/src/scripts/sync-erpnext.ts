/**
 * npm run sync                           changes since the last successful run
 * npm run sync -- --full                 everything
 * npm run sync -- --only customers       one entity (customers | contacts)
 * npm run sync -- --every 15             keep running, every 15 minutes (Docker scheduler)
 */
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { createDatabase } from '../db/client.js';
import { runErpnextSync } from '../erpnext/sync.js';

const { values } = parseArgs({
  options: {
    full: { type: 'boolean', default: false },
    only: { type: 'string' },
    every: { type: 'string' },
  },
});

if (values.only && !['customers', 'contacts'].includes(values.only)) {
  console.error('--only must be customers or contacts');
  process.exit(1);
}
const only = values.only as 'customers' | 'contacts' | undefined;
const everyMinutes = values.every ? Number(values.every) : 0;

const config = loadConfig();
const { db, pool } = createDatabase(config.databaseUrl);

async function once(full: boolean): Promise<boolean> {
  const result = await runErpnextSync(db, config.erpnext, { full, only });
  if (!result.configured) {
    console.error('ERPNext is not configured. Set ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET in .env.');
    return false;
  }
  for (const log of result.logs) {
    const line = `${new Date().toISOString()} ${log.entity.padEnd(10)} ${log.mode.padEnd(12)} ${log.status.padEnd(8)} new ${log.createdCount}, updated ${log.updatedCount}, skipped ${log.skippedCount}`;
    (log.status === 'success' ? console.log : console.error)(line + (log.status === 'failed' ? ` | ${log.message}` : ''));
  }
  return result.ok;
}

if (everyMinutes > 0) {
  // Scheduler mode: a failed run is logged and tried again next time
  for (;;) {
    await once(values.full ?? false).catch((err) => console.error('Sync crashed:', err));
    await new Promise((r) => setTimeout(r, everyMinutes * 60_000));
  }
} else {
  const ok = await once(values.full ?? false).finally(() => pool.end());
  process.exit(ok ? 0 : 1);
}
