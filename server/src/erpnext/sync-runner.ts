/** Run or retry a sync from the Sync Log screen. */
import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { HttpError } from '../lib/errors.js';
import { syncHolidays } from '../sla/holiday-sync.js';
import type { FetchFn } from './client.js';
import { assertRetryable, getSyncLog, SYNC_ENTITIES, type RunMeta, type SyncEntity } from './sync-log.js';
import { runErpnextSync } from './sync.js';

type Deps = { db: Db; config: Config; fetchFn?: FetchFn; sleep?: (ms: number) => Promise<void> };

export async function runSync(deps: Deps, raw: unknown, meta: RunMeta) {
  const body = (raw ?? {}) as { entity?: unknown; full?: unknown };
  const entity = String(body.entity ?? '');
  if (!(SYNC_ENTITIES as readonly string[]).includes(entity)) {
    throw new HttpError(422, 'Choose what to sync.', { entity: 'Choose Customers, Contacts, Sites, Projects or Holidays.' });
  }
  return runOne(deps, entity as SyncEntity, body.full === true, meta);
}

async function runOne(deps: Deps, entity: SyncEntity, full: boolean, meta: RunMeta) {
  if (entity === 'holidays') {
    try {
      const r = await syncHolidays(deps.db, deps.config.erpnext, deps.fetchFn, deps.sleep, meta);
      return getSyncLog(deps.db, r.logId);
    } catch (err) {
      // The failure is already in the log; give the screen the log row
      const logId = err instanceof HttpError ? (err.data?.logId as number | undefined) : undefined;
      if (logId) return getSyncLog(deps.db, logId);
      throw err;
    }
  }
  const result = await runErpnextSync(deps.db, deps.config.erpnext, { full, only: entity, ...meta }, deps.fetchFn, deps.sleep);
  if (!result.configured) throw new HttpError(400, 'ERPNext is not configured. Add ERPNEXT_API_KEY and ERPNEXT_API_SECRET to .env.');
  return result.logs[0]!;
}

/** Retry a failed run: same entity, same mode (a full run is retried as full). */
export async function retrySync(deps: Deps, logId: number, userId: number) {
  const failed = await getSyncLog(deps.db, logId);
  await assertRetryable(deps.db, failed);
  return runOne(deps, failed.entity as SyncEntity, failed.mode === 'full', { trigger: 'retry', by: userId, retryOf: failed.id });
}
