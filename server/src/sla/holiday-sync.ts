/**
 * Holidays from ERPNext: reads each Holiday List named in ERPNEXT_HOLIDAY_LISTS.
 * Weekly offs (e.g. every Sunday) are skipped: Business Hours already handle them.
 * Holidays added by hand here are never changed.
 */
import type { ErpnextSettings } from '../config.js';
import type { Db } from '../db/client.js';
import { ErpnextClient, ErpnextError, type FetchFn } from '../erpnext/client.js';
import { HttpError } from '../lib/errors.js';
import { saveErpnextHolidays } from './sla.service.js';
import { withSyncLog, type RunMeta } from '../erpnext/sync-log.js';

export async function syncHolidays(
  db: Db,
  settings: ErpnextSettings,
  fetchFn?: FetchFn,
  sleep?: (ms: number) => Promise<void>,
  meta: RunMeta = {},
) {
  const client = new ErpnextClient(settings, fetchFn, sleep);
  if (!client.isConfigured()) throw new HttpError(400, 'ERPNext is not configured. Add ERPNEXT_API_KEY and ERPNEXT_API_SECRET to .env.');
  if (!settings.holidayLists.length) {
    throw new HttpError(400, 'No Holiday List set. Add ERPNEXT_HOLIDAY_LISTS=<name of the Holiday List in ERPNext> to .env.');
  }
  let read = 0;
  let saved = { added: 0, updated: 0 };
  const log = await withSyncLog(db, 'holidays', 'full', meta, async (counts) => {
    const rows: { date: string; description: string }[] = [];
    for (const name of settings.holidayLists) {
      try {
        const doc = await client.getDoc('Holiday List', name);
        const list = Array.isArray(doc.holidays) ? (doc.holidays as Record<string, unknown>[]) : [];
        for (const h of list) {
          if (Number(h.weekly_off ?? 0) === 1) continue;
          rows.push({ date: String(h.holiday_date ?? ''), description: String(h.description ?? '') });
        }
      } catch (err) {
        if (err instanceof ErpnextError) throw new Error(`Holiday List "${name}": ${err.message}`);
        throw err;
      }
    }
    read = rows.length;
    saved = await saveErpnextHolidays(db, rows);
    counts.created = saved.added;
    counts.updated = saved.updated;
    counts.notes.push(`Read ${read} holidays from ${settings.holidayLists.join(', ')}; ${read - saved.added - saved.updated} already up to date.`);
  });
  if (log.status === 'failed') throw new HttpError(502, log.message, undefined, { logId: log.id });
  return { lists: settings.holidayLists, read, ...saved, logId: log.id };
}
