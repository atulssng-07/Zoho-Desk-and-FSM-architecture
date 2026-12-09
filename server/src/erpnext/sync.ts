/**
 * ERPNext -> HelpDesk Pro sync for Customer (1.1) and Contact (1.2).
 * Each run writes one sync_logs row, success or failure.
 */
import { and, desc, eq } from 'drizzle-orm';
import type { ErpnextSettings } from '../config.js';
import { writeContact } from '../customers/contacts.service.js';
import type { Db } from '../db/client.js';
import { contacts, customers, syncLogs, type SyncLog } from '../db/schema.js';
import { isValidMobile } from '../lib/phone.js';
import { ErpnextClient, type FetchFn } from './client.js';

type Row = Record<string, unknown>;
type Counts = { created: number; updated: number; skipped: number; notes: string[] };
type Entity = 'customers' | 'contacts';

const CUSTOMER_FIELDS = ['name', 'customer_name', 'customer_group', 'gstin', 'primary_address', 'disabled', 'modified'];
const CONTACT_FIELDS = [
  'name', 'first_name', 'last_name', 'designation', 'mobile_no', 'phone',
  'email_id', 'is_primary_contact', 'modified',
  '`tabDynamic Link`.link_name',
];

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();

function note(counts: Counts, message: string) {
  if (counts.notes.length < 50) counts.notes.push(message);
}

/** ERPNext sends the address as HTML with <br> tags; keep it as plain lines. */
export function cleanAddress(value: unknown): string {
  const text = str(value);
  if (!text) return '';
  const plain = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ');
  return plain
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n');
}

/** "YYYY-MM-DD HH:mm:ss" in ERPNext's local time zone. */
export function erpnextDateTime(date: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

export async function lastSuccessStart(db: Db, entity: Entity): Promise<Date | null> {
  const [row] = await db
    .select({ startedAt: syncLogs.startedAt })
    .from(syncLogs)
    .where(and(eq(syncLogs.source, 'erpnext'), eq(syncLogs.entity, entity), eq(syncLogs.status, 'success')))
    .orderBy(desc(syncLogs.startedAt), desc(syncLogs.id))
    .limit(1);
  return row?.startedAt ?? null;
}

export async function latestSyncLog(db: Db, entity: Entity): Promise<SyncLog | null> {
  const [row] = await db
    .select()
    .from(syncLogs)
    .where(and(eq(syncLogs.source, 'erpnext'), eq(syncLogs.entity, entity)))
    .orderBy(desc(syncLogs.startedAt), desc(syncLogs.id))
    .limit(1);
  return row ?? null;
}

/** Shared run logic: pick incremental/full, log the run, never lose an error. */
async function runEntity(
  db: Db,
  settings: ErpnextSettings,
  entity: Entity,
  full: boolean,
  process: (since: Date | null, counts: Counts) => Promise<void>,
): Promise<SyncLog> {
  let since: Date | null = null;
  if (!full) {
    const last = await lastSuccessStart(db, entity);
    // No successful run yet = read everything (logged as full)
    if (last) since = new Date(last.getTime() - settings.overlapMinutes * 60_000);
  }

  const [log] = await db
    .insert(syncLogs)
    .values({ entity, mode: since ? 'incremental' : 'full', status: 'running', startedAt: new Date() })
    .returning();

  const counts: Counts = { created: 0, updated: 0, skipped: 0, notes: [] };
  let status = 'success';
  let message = '';
  try {
    await process(since, counts);
    message = counts.notes.join('\n');
  } catch (err) {
    status = 'failed';
    message = (err as Error).message;
    console.error(`ERPNext ${entity} sync failed:`, err);
  }

  const [done] = await db
    .update(syncLogs)
    .set({
      status,
      message: message.slice(0, 4000),
      createdCount: counts.created,
      updatedCount: counts.updated,
      skippedCount: counts.skipped,
      finishedAt: new Date(),
    })
    .where(eq(syncLogs.id, log!.id))
    .returning();
  return done!;
}

function modifiedFilter(doctype: string, since: Date | null, timeZone: string): unknown[] {
  return since ? [[doctype, 'modified', '>=', erpnextDateTime(since, timeZone)]] : [];
}

/**
 * ERPNext Customer -> customers.
 *  - matched on erpnext_id (the ERPNext document name)
 *  - Disabled in ERPNext -> Blocked here
 *  - a customer removed here earlier is restored if it comes back
 */
export function syncCustomers(db: Db, client: ErpnextClient, settings: ErpnextSettings, full = false) {
  return runEntity(db, settings, 'customers', full, async (since, counts) => {
    const rows = client.list('Customer', CUSTOMER_FIELDS, modifiedFilter('Customer', since, settings.timezone), 'modified asc');
    for await (const row of rows) {
      const erpnextId = str(row.name);
      if (!erpnextId) {
        counts.skipped++;
        note(counts, 'Skipped a customer row with no name.');
        continue;
      }

      const values = {
        customerName: (str(row.customer_name) || erpnextId).slice(0, 255),
        customerGroup: str(row.customer_group).slice(0, 140),
        gstin: str(row.gstin).toUpperCase().slice(0, 15),
        billingAddress: cleanAddress(row.primary_address),
        status: row.disabled ? ('Blocked' as const) : ('Active' as const),
        lastSyncedAt: new Date(),
        deletedAt: null,
        updatedAt: new Date(),
      };

      const [existing] = await db.select({ id: customers.id }).from(customers).where(eq(customers.erpnextId, erpnextId)).limit(1);
      if (existing) {
        await db.update(customers).set(values).where(eq(customers.id, existing.id));
        counts.updated++;
      } else {
        await db.insert(customers).values({ ...values, erpnextId });
        counts.created++;
      }
    }
  });
}

/**
 * ERPNext Contact (linked to a Customer) -> contacts.
 *  - one row per ERPNext contact per linked customer
 *  - contacts of a customer not in HelpDesk Pro yet are skipped
 *    (customers are always synced first)
 *  - ERPNext contacts are read-only in HelpDesk Pro
 */
export function syncContacts(db: Db, client: ErpnextClient, settings: ErpnextSettings, full = false) {
  return runEntity(db, settings, 'contacts', full, async (since, counts) => {
    const filters = [['Dynamic Link', 'link_doctype', '=', 'Customer'], ...modifiedFilter('Contact', since, settings.timezone)];
    const rows = client.list('Contact', CONTACT_FIELDS, filters, '`tabContact`.modified asc');
    const customerIds = new Map<string, number | null>();

    for await (const row of rows) {
      const erpnextId = str(row.name);
      const customerErpnextId = str(row.link_name);
      if (!erpnextId || !customerErpnextId) {
        counts.skipped++;
        continue;
      }

      if (!customerIds.has(customerErpnextId)) {
        const [c] = await db
          .select({ id: customers.id })
          .from(customers)
          .where(eq(customers.erpnextId, customerErpnextId))
          .limit(1);
        customerIds.set(customerErpnextId, c?.id ?? null);
      }
      const customerId = customerIds.get(customerErpnextId);
      if (!customerId) {
        counts.skipped++;
        note(counts, `Contact ${erpnextId}: customer ${customerErpnextId} not found in HelpDesk Pro.`);
        continue;
      }

      const [existing] = await db
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.erpnextId, erpnextId), eq(contacts.customerId, customerId)))
        .limit(1);

      const name = `${str(row.first_name)} ${str(row.last_name)}`.trim();
      const saved = await writeContact(
        db,
        {
          contactName: (name || erpnextId).slice(0, 140),
          customerId,
          designation: str(row.designation).slice(0, 140),
          mobile: str(row.mobile_no) || str(row.phone),
          whatsapp: '', // re-defaults to the (possibly changed) mobile
          email: str(row.email_id).slice(0, 140),
          isPrimary: !!row.is_primary_contact,
          erpnextId,
          lastSyncedAt: new Date(),
          deletedAt: null,
        },
        existing?.id,
      );

      if (!isValidMobile(saved.mobile)) {
        note(counts, `Contact ${erpnextId} (${saved.contactName}): no valid mobile number in ERPNext.`);
      }
      if (existing) counts.updated++;
      else counts.created++;
    }
  });
}

export type SyncResult = { configured: boolean; logs: SyncLog[]; ok: boolean };

/** Customers first, then contacts (unless contact sync is off). */
export async function runErpnextSync(
  db: Db,
  settings: ErpnextSettings,
  options: { full?: boolean; only?: Entity } = {},
  fetchFn?: FetchFn,
  sleep?: (ms: number) => Promise<void>,
): Promise<SyncResult> {
  const client = new ErpnextClient(settings, fetchFn, sleep);
  if (!client.isConfigured()) return { configured: false, logs: [], ok: false };

  const logs: SyncLog[] = [];
  if (!options.only || options.only === 'customers') logs.push(await syncCustomers(db, client, settings, options.full));
  if (options.only === 'contacts' || (!options.only && settings.syncContacts)) {
    logs.push(await syncContacts(db, client, settings, options.full));
  }
  return { configured: true, logs, ok: logs.every((l) => l.status === 'success') };
}
