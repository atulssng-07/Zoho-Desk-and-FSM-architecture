/**
 * ERPNext -> HelpDesk Pro sync for Customer (1.1) and Contact (1.2).
 * Each run writes one sync_logs row, success or failure.
 */
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { ErpnextSettings } from '../config.js';
import { writeContact } from '../customers/contacts.service.js';
import type { Db } from '../db/client.js';
import { contacts, customers, erpProjects, selectOptions, sites, syncLogs, zones, type SyncLog } from '../db/schema.js';
import { isValidMobile } from '../lib/phone.js';
import { ErpnextClient, ErpnextError, type FetchFn } from './client.js';
import { withSyncLog, type Counts, type RunMeta } from './sync-log.js';

type Row = Record<string, unknown>;
type Entity = 'customers' | 'contacts' | 'sites' | 'projects';

const CUSTOMER_FIELDS = ['name', 'customer_name', 'customer_group', 'gstin', 'primary_address', 'disabled', 'modified'];
const CONTACT_FIELDS = [
  'name', 'first_name', 'last_name', 'designation', 'mobile_no', 'phone',
  'email_id', 'is_primary_contact', 'modified',
  '`tabDynamic Link`.link_name',
];
const BILLING_ADDRESS_FIELDS = [
  'name', 'address_type', 'address_line1', 'address_line2', 'city', 'state', 'pincode',
  'disabled', 'is_primary_address', 'is_shipping_address', 'modified', '`tabDynamic Link`.link_name',
];

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();

function note(counts: Counts, message: string) {
  if (counts.notes.length < 50) counts.notes.push(message);
}

function normalisePlace(value: unknown): string {
  return str(value).normalize('NFKC').replace(/[‐‑‒–—―-]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

async function billingAddressByCustomer(client: ErpnextClient, counts: Counts) {
  const out = new Map<string, string>();
  try {
    const candidates: Row[] = [];
    for await (const row of client.list('Address', BILLING_ADDRESS_FIELDS, [['Dynamic Link', 'link_doctype', '=', 'Customer']], 'modified desc')) candidates.push(row);
    const grouped = new Map<string, Row[]>();
    for (const row of candidates) {
      const customer = str(row.link_name);
      if (!customer || row.disabled || (!row.is_primary_address && str(row.address_type).toLowerCase() !== 'billing') || row.is_shipping_address) continue;
      const address = cleanAddress([str(row.address_line1), str(row.address_line2)].filter(Boolean).join('\n'));
      if (!address) continue;
      const list = grouped.get(customer) ?? [];
      list.push(row);
      grouped.set(customer, list);
    }
    for (const [customer, rows] of grouped) {
      rows.sort((a, b) => Number(!!b.is_primary_address) - Number(!!a.is_primary_address) || str(b.modified).localeCompare(str(a.modified)) || str(a.name).localeCompare(str(b.name)));
      const top = rows[0]!;
      const tied = rows.filter((r) => Number(!!r.is_primary_address) === Number(!!top.is_primary_address) && str(r.modified) === str(top.modified));
      if (tied.length > 1) note(counts, `Billing address for customer ${customer} is ambiguous; left unset.`);
      else out.set(customer, cleanAddress([str(top.address_line1), str(top.address_line2)].filter(Boolean).join('\n')));
    }
  } catch (err) {
    note(counts, `Billing-address fallback unavailable: ${(err as Error).message.slice(0, 180)}`);
  }
  return out;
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
  meta: RunMeta,
  process: (since: Date | null, counts: Counts) => Promise<void>,
): Promise<SyncLog> {
  let since: Date | null = null;
  if (!full) {
    const last = await lastSuccessStart(db, entity);
    // No successful run yet = read everything (logged as full)
    if (last) since = new Date(last.getTime() - settings.overlapMinutes * 60_000);
  }
  return withSyncLog(db, entity, since ? 'incremental' : 'full', meta, (counts) => process(since, counts));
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
export function syncCustomers(db: Db, client: ErpnextClient, settings: ErpnextSettings, full = false, meta: RunMeta = {}) {
  return runEntity(db, settings, 'customers', full, meta, async (since, counts) => {
    const rows = client.list('Customer', CUSTOMER_FIELDS, modifiedFilter('Customer', since, settings.timezone), 'modified asc');
    const customerRows: Row[] = [];
    for await (const row of rows) customerRows.push(row);
    const billingFallbacks = customerRows.some((row) => !cleanAddress(row.primary_address)) ? await billingAddressByCustomer(client, counts) : new Map<string, string>();
    for (const row of customerRows) {
      const erpnextId = str(row.name);
      if (!erpnextId) {
        counts.skipped++;
        note(counts, 'Skipped a customer row with no name.');
        continue;
      }

      const [existing] = await db.select({ id: customers.id, billingAddress: customers.billingAddress }).from(customers).where(eq(customers.erpnextId, erpnextId)).limit(1);
      const primaryAddress = cleanAddress(row.primary_address);
      const billingAddress = primaryAddress || (!existing?.billingAddress ? billingFallbacks.get(erpnextId) ?? '' : existing.billingAddress);
      const values = {
        customerName: (str(row.customer_name) || erpnextId).slice(0, 255),
        customerGroup: str(row.customer_group).slice(0, 140),
        gstin: str(row.gstin).toUpperCase().slice(0, 15),
        billingAddress,
        status: row.disabled ? ('Blocked' as const) : ('Active' as const),
        lastSyncedAt: new Date(),
        deletedAt: null,
        updatedAt: new Date(),
      };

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
export function syncContacts(db: Db, client: ErpnextClient, settings: ErpnextSettings, full = false, meta: RunMeta = {}) {
  return runEntity(db, settings, 'contacts', full, meta, async (since, counts) => {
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

/** Customers first, then contacts and sites (each can be switched off). */
export async function runErpnextSync(
  db: Db,
  settings: ErpnextSettings,
  options: { full?: boolean; only?: Entity } & RunMeta = {},
  fetchFn?: FetchFn,
  sleep?: (ms: number) => Promise<void>,
): Promise<SyncResult> {
  const client = new ErpnextClient(settings, fetchFn, sleep);
  if (!client.isConfigured()) return { configured: false, logs: [], ok: false };

  const logs: SyncLog[] = [];
  if (!options.only || options.only === 'customers') logs.push(await syncCustomers(db, client, settings, options.full, options));
  if (options.only === 'contacts' || (!options.only && settings.syncContacts)) {
    logs.push(await syncContacts(db, client, settings, options.full, options));
  }
  if (options.only === 'sites' || (!options.only && settings.syncSites)) {
    logs.push(await syncSites(db, client, settings, options.full, options));
  }
  // Projects after customers (a project links to its customer)
  if (!options.only || options.only === 'projects') logs.push(await syncProjects(db, client, settings, options.full, options));
  return { configured: true, logs, ok: logs.every((l) => l.status === 'success') };
}

// ---- ERPNext Address -> sites ----------------------------------------------------------------

const ADDRESS_FIELDS = [
  'name', 'address_title', 'address_type', 'address_line1', 'address_line2', 'city', 'state', 'pincode',
  'disabled', 'modified', '`tabDynamic Link`.link_name',
];
// Many ERPNext setups add GPS fields to Address: read them when present
const ADDRESS_GPS = ['latitude', 'longitude'];

/** Zone for a site: one whose places include the city (same state first), else the state's only zone. */
async function zoneFor(db: Db, state: string, city: string) {
  const list = await db.select({ id: zones.id, state: zones.state, locations: zones.locations }).from(zones).where(and(isNull(zones.deletedAt), eq(zones.isActive, true)));
  const c = normalisePlace(city);
  const st = normalisePlace(state);
  const has = (z: (typeof list)[number]) => !!c && z.locations.some((l) => normalisePlace(l) === c);
  const byCity = list.find((z) => has(z) && normalisePlace(z.state) === st) ?? list.find((z) => has(z) && !normalisePlace(z.state));
  if (byCity) return byCity.id;
  const ofState = list.filter((z) => st && normalisePlace(z.state) === st);
  return ofState.length === 1 ? ofState[0]!.id : null;
}

/**
 * ERPNext Address (linked to a Customer) -> sites. One site per customer + address.
 *  - Address fields (address, city, state, PIN, active) follow ERPNext.
 *  - Location pin, geo-fence, contact, zone and access notes stay as set in HelpDesk Pro;
 *    an ERPNext latitude/longitude fills a site only when it has none. Nothing is written to ERPNext.
 *  - A site with the same name added here earlier is linked, not duplicated.
 */
export function syncSites(db: Db, client: ErpnextClient, settings: ErpnextSettings, full = false, meta: RunMeta = {}) {
  return runEntity(db, settings, 'sites', full, meta, async (since, counts) => {
    const filters = [['Dynamic Link', 'link_doctype', '=', 'Customer'], ...modifiedFilter('Address', since, settings.timezone)];
    const states = await db.select({ value: selectOptions.value }).from(selectOptions).where(eq(selectOptions.listKey, 'states'));
    const stateOf = (v: string) => states.find((x) => x.value.toLowerCase() === v.toLowerCase())?.value ?? v;
    let gps = true;
    const rows: Row[] = [];
    try {
      for await (const row of client.list('Address', [...ADDRESS_FIELDS, ...ADDRESS_GPS], filters, '`tabAddress`.modified asc')) rows.push(row);
    } catch (err) {
      if (!(err instanceof ErpnextError) || !/latitude|longitude|field not permitted|unknown column/i.test(err.message)) throw err;
      note(counts, `Address GPS fields unavailable (${/HTTP 417/.test(err.message) ? 'ERPNext rejected the field request' : 'field unsupported or not permitted'}); synchronized without coordinates.`);
      gps = false;
      rows.length = 0;
      for await (const row of client.list('Address', ADDRESS_FIELDS, filters, '`tabAddress`.modified asc')) rows.push(row);
    }
    if (!gps) note(counts, 'ERPNext Address has no latitude/longitude fields: site locations stay as set in HelpDesk Pro.');
    for (const row of rows) {
      const erpnextId = str(row.name).slice(0, 255);
      const customerErp = str(row.link_name);
      if (!erpnextId || !customerErp) {
        counts.skipped++;
        continue;
      }
      const [customer] = await db.select({ id: customers.id, name: customers.customerName }).from(customers).where(and(eq(customers.erpnextId, customerErp), isNull(customers.deletedAt))).limit(1);
      if (!customer) {
        counts.skipped++;
        note(counts, `Address ${erpnextId}: customer ${customerErp} not found in HelpDesk Pro.`);
        continue;
      }
      const address = [str(row.address_line1), str(row.address_line2)].filter(Boolean).join(', ');
      const city = str(row.city).slice(0, 80);
      const state = stateOf(str(row.state)).slice(0, 60);
      const pincode = str(row.pincode).replace(/\s+/g, '');
      const type = str(row.address_type).slice(0, 40);
      const title = str(row.address_title);
      // Address title is often just the customer name: then name the site by type + city
      const siteName = (title && title.toLowerCase() !== customer.name.toLowerCase() ? title : [type || 'Address', city].filter(Boolean).join(' – ')).slice(0, 140);
      const lat = Number(row.latitude);
      const lng = Number(row.longitude);
      const pin = gps && Number.isFinite(lat) && Number.isFinite(lng) && lat >= 6 && lat <= 38 && lng >= 68 && lng <= 98 ? { latitude: lat, longitude: lng } : null;

      const [existing] = await db.select().from(sites).where(and(eq(sites.customerId, customer.id), eq(sites.erpnextAddressId, erpnextId))).limit(1);
      if (!/^[1-9][0-9]{5}$/.test(pincode)) {
        counts.skipped++;
        note(counts, `Address ${erpnextId} (${customer.name}): PIN code "${pincode}" is not 6 digits — fix it in ERPNext.`);
        continue;
      }
      if (!address) {
        counts.skipped++;
        note(counts, `Address ${erpnextId} (${customer.name}): no address line.`);
        continue;
      }
      const common = { address, city, state, pincode, addressType: type, status: row.disabled ? ('Inactive' as const) : ('Active' as const), lastSyncedAt: new Date(), updatedAt: new Date() };
      const pinSet = (hasPin: boolean) => (pin && !hasPin ? { ...pin, locationSource: 'ERPNext', locationSetAt: new Date(), locationAccuracyM: null } : {});
      if (existing) {
        await db.update(sites).set({ ...common, deletedAt: null, ...pinSet(existing.latitude !== null) }).where(eq(sites.id, existing.id));
        counts.updated++;
        continue;
      }
      // Same name added by hand earlier: link it instead of making a second site
      const [same] = await db
        .select()
        .from(sites)
        .where(and(eq(sites.customerId, customer.id), isNull(sites.deletedAt), sql`lower(${sites.siteName}) = lower(${siteName})`))
        .limit(1);
      if (same && !same.erpnextAddressId) {
        await db.update(sites).set({ ...common, erpnextAddressId: erpnextId, ...pinSet(same.latitude !== null) }).where(eq(sites.id, same.id));
        counts.updated++;
        note(counts, `Address ${erpnextId}: linked to existing site "${same.siteName}" (${customer.name}).`);
        continue;
      }
      const zoneId = await zoneFor(db, state, city);
      if (!zoneId) {
        counts.skipped++;
        note(counts, `Address ${erpnextId} (${customer.name}, ${city || 'no city'}, ${state || 'no state'}): no zone covers this city — add the city to a zone (Setup → Zones) and sync again.`);
        continue;
      }
      const name = same ? `${siteName} (${erpnextId})`.slice(0, 140) : siteName;
      await db.insert(sites).values({ ...common, siteName: name, customerId: customer.id, zoneId, erpnextAddressId: erpnextId, ...(pin ? { ...pin, locationSource: 'ERPNext', locationSetAt: new Date() } : {}) });
      counts.created++;
    }
  });
}

// ---- ERPNext Project -> erp_projects (read-only copy) ----------------------------------------

const PROJECT_FIELDS = [
  'name', 'project_name', 'status', 'project_type', 'priority', 'customer', 'company', 'department', 'sales_order',
  'expected_start_date', 'expected_end_date', 'actual_start_date', 'actual_end_date', 'percent_complete', 'notes', 'is_active', 'modified',
];
const PROJECT_BASIC_FIELDS = ['name', 'project_name', 'status', 'customer', 'expected_start_date', 'expected_end_date', 'modified'];
const isoDate = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const plain = (v: unknown) =>
  str(v)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** Save one ERPNext Project row. Missing values in the answer never blank out what is already stored. */
export async function upsertProject(db: Db, row: Row): Promise<'created' | 'updated' | 'skipped'> {
  const name = str(row.name);
  if (!name) return 'skipped';
  const customerErp = str(row.customer);
  const [cust] = customerErp ? await db.select({ id: customers.id }).from(customers).where(eq(customers.erpnextId, customerErp)).limit(1) : [];
  const [existing] = await db.select().from(erpProjects).where(eq(erpProjects.name, name)).limit(1);
  const keep = <T,>(v: T | null | '', old: T | null | undefined) => (v === null || v === '' ? (old ?? null) : v);
  const pct = row.percent_complete === null || row.percent_complete === undefined ? null : Number(row.percent_complete);
  const values = {
    projectName: (str(row.project_name) || existing?.projectName || name).slice(0, 255),
    status: (str(row.status) || existing?.status || '').slice(0, 40),
    projectType: (str(row.project_type) || existing?.projectType || '').slice(0, 140),
    priority: (str(row.priority) || existing?.priority || '').slice(0, 40),
    customerErpnextId: customerErp.slice(0, 140) || (existing?.customerErpnextId ?? ''),
    customerId: cust?.id ?? (customerErp ? null : (existing?.customerId ?? null)),
    company: (str(row.company) || existing?.company || '').slice(0, 140),
    department: (str(row.department) || existing?.department || '').slice(0, 140),
    salesOrder: (str(row.sales_order) || existing?.salesOrder || '').slice(0, 140),
    expectedStart: keep(isoDate(row.expected_start_date), existing?.expectedStart),
    expectedEnd: keep(isoDate(row.expected_end_date), existing?.expectedEnd),
    actualStart: keep(isoDate(row.actual_start_date), existing?.actualStart),
    actualEnd: keep(isoDate(row.actual_end_date), existing?.actualEnd),
    percentComplete: pct !== null && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : (existing?.percentComplete ?? null),
    notes: 'notes' in row ? plain(row.notes).slice(0, 5000) : (existing?.notes ?? ''),
    isActive: row.is_active === undefined ? (existing?.isActive ?? true) : !(row.is_active === 'No' || row.is_active === 0 || row.is_active === false),
    erpModifiedAt: typeof row.modified === 'string' ? new Date(row.modified.replace(' ', 'T')) : (existing?.erpModifiedAt ?? null),
    lastSyncedAt: new Date(),
  };
  if (existing) {
    await db.update(erpProjects).set(values).where(eq(erpProjects.id, existing.id));
    return 'updated';
  }
  await db.insert(erpProjects).values({ ...values, name });
  return 'created';
}

/** ERPNext Project -> erp_projects. Matched on the ERPNext Project ID; nothing is written to ERPNext. */
export function syncProjects(db: Db, client: ErpnextClient, settings: ErpnextSettings, full = false, meta: RunMeta = {}) {
  return runEntity(db, settings, 'projects', full, meta, async (since, counts) => {
    const read = async function* () {
      try {
        yield* client.list('Project', PROJECT_FIELDS, (since ? [['modified', '>=', erpnextDateTime(since, settings.timezone)]] : []), 'modified asc');
      } catch (err) {
        // Some ERPNext set-ups refuse a field (removed / restricted): read the basic fields only
        if (!/not permitted|DataError|Unknown column|417/i.test((err as Error).message)) throw err;
        note(counts, `ERPNext refused some Project fields (${(err as Error).message.slice(0, 160)}); read the basic fields only.`);
        yield* client.list('Project', PROJECT_BASIC_FIELDS, (since ? [['modified', '>=', erpnextDateTime(since, settings.timezone)]] : []), 'modified asc');
      }
    };
    for await (const row of read()) {
      try {
        const r = await upsertProject(db, row);
        if (r === 'skipped') {
          counts.skipped++;
          note(counts, 'Skipped a project row with no name.');
        } else counts[r]++;
      } catch (err) {
        counts.skipped++;
        note(counts, `Project ${str(row.name)}: ${(err as Error).message}`);
      }
    }
  });
}
