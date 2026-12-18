/**
 * Serial Number & Warranty Verification.
 *
 *  - Lookup: one serial number, traced in ERPNext on demand (trace.ts) and kept in erp_serials as a reference
 *    copy (refreshed when older than 6 hours, or on "Refresh from ERPNext"). ERPNext stays the source of truth.
 *  - Customer-wise: serial numbers on the customer's ERPNext Delivery Notes, fetched on request; the register
 *    then reads the local copy (server-side filters, paging, export).
 *  - Ownership check for a work order: does this serial belong to the chosen customer (by the ERPNext delivery
 *    customer = the customer's ERPNext ID)? Mismatches are shown, never silently accepted.
 *  - Coverage suggestion: valid warranty -> Warranty; else an AMC in force for the site/category -> AMC;
 *    else Chargeable; unclear (not found, other customer, warranty dates missing) -> "Coverage verification required".
 *  - Service history: HelpDesk Pro work orders, visits and service reports for the serial; local assets and AMC.
 */
import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import {
  amcContracts,
  amcContractSites,
  assets,
  customers,
  erpSerials,
  erpSerialSyncs,
  serviceCalls,
  serviceReportMaterials,
  serviceReports,
  sites,
  ticketAssets,
  tickets,
  type SerialSnapshot,
  type WarrantyStatus,
} from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { ErpnextClient, type FetchFn } from '../erpnext/client.js';
import type { ErpnextSettings } from '../config.js';
import { SerialErpError, SerialReader, serialsOfCustomer, traceSerial, warrantyOf } from './trace.js';

type SerialRow = typeof erpSerials.$inferSelect;
export type SerialDeps = { erp: ErpnextSettings; fetchFn?: FetchFn; sleep?: (ms: number) => Promise<void>; today: string };

const FRESH_MS = 6 * 3600_000;
const SERIAL_RE = /^[\p{L}\p{N} ._\-/#:()]{1,140}$/u;
export const cleanSerial = (raw: unknown) => {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) throw invalid({ serial: 'Enter a serial number.' });
  if (!SERIAL_RE.test(s)) throw invalid({ serial: 'Use letters, numbers and - _ . / # : ( ) only.' });
  return s;
};
const reader = (d: SerialDeps) => new SerialReader(new ErpnextClient(d.erp, d.fetchFn, d.sleep));
const erpError = (e: unknown): never => {
  if (e instanceof SerialErpError) throw new HttpError(e.kind === 'permission' ? 403 : 502, e.message);
  throw e;
};

/** Warranty status worked out for today (never stored: it changes every day). */
export function warrantyNow(r: Pick<SerialRow, 'warrantyStart' | 'warrantyExpiry' | 'warrantyPeriodDays' | 'issues'>, today: string) {
  return warrantyOf({ ...r, issues: r.issues }, today, r.warrantyPeriodDays === 0 && !r.warrantyExpiry);
}
/** Same rule in SQL, for filters and the register. */
const statusSql = (today: string) => sql<WarrantyStatus>`case
  when ${erpSerials.warrantyExpiry} is null and ${erpSerials.warrantyPeriodDays} = 0 then 'Warranty Not Applicable'
  when ${erpSerials.warrantyExpiry} is null then 'Warranty Information Missing'
  when ${erpSerials.warrantyStart} is not null and ${erpSerials.warrantyExpiry} < ${erpSerials.warrantyStart} then 'Warranty Information Missing'
  when ${erpSerials.warrantyStart} is not null and ${erpSerials.warrantyStart} > ${today}::date then 'Warranty Not Started'
  when ${erpSerials.warrantyExpiry} < ${today}::date then 'Warranty Expired'
  else 'Under Warranty' end`;

async function save(db: Db, t: NonNullable<Awaited<ReturnType<typeof traceSerial>>>) {
  const [cust] = t.erpCustomer ? await db.select({ id: customers.id }).from(customers).where(eq(customers.erpnextId, t.erpCustomer)).limit(1) : [];
  const values = { ...t, customerId: cust?.id ?? null, syncedAt: new Date() };
  const have = await cached(db, t.serialNo);
  const [row] = have ? await db.update(erpSerials).set(values).where(eq(erpSerials.id, have.id)).returning() : await db.insert(erpSerials).values(values).returning();
  return row!;
}

async function cached(db: Db, serial: string) {
  const [r] = await db.select().from(erpSerials).where(sql`lower(${erpSerials.serialNo}) = lower(${serial})`).limit(1);
  return r ?? null;
}

/** One serial number: the local copy if fresh, else traced in ERPNext now. */
export async function lookupSerial(db: Db, raw: unknown, d: SerialDeps, opts: { refresh?: boolean } = {}) {
  const serial = cleanSerial(raw);
  const have = await cached(db, serial);
  if (have && !opts.refresh && Date.now() - have.syncedAt.getTime() < FRESH_MS) return { row: have, stale: false, error: '' };
  try {
    const t = await traceSerial(reader(d), serial);
    if (!t) {
      if (have) await db.delete(erpSerials).where(eq(erpSerials.id, have.id)); // gone from ERPNext
      throw new HttpError(404, `Serial number "${serial}" was not found in ERPNext (no Serial No record and no submitted Delivery Note or Sales Invoice with it).`);
    }
    return { row: await save(db, t), stale: false, error: '' };
  } catch (e) {
    if (e instanceof SerialErpError && have) return { row: have, stale: true, error: e.message }; // ERPNext down: show the last copy, clearly marked
    return erpError(e);
  }
}

// ---- Shapes for the screens ---------------------------------------------------------------------------

async function customerOf(db: Db, id: number | null) {
  if (!id) return null;
  const [c] = await db.select({ id: customers.id, name: customers.customerName, code: customers.erpnextId, group: customers.customerGroup, address: customers.billingAddress }).from(customers).where(eq(customers.id, id)).limit(1);
  return c ?? null;
}

/** AMC in force for this serial: through the matching HelpDesk Pro asset's site, else any of the customer's. */
export async function amcFor(db: Db, serial: string, customerId: number | null, today: string) {
  if (!customerId) return { status: 'No customer', contract: null as null | { id: number; no: string; endDate: string; scope: string } };
  const [asset] = await db.select({ id: assets.id, siteId: assets.siteId, code: assets.assetCode }).from(assets).where(and(eq(assets.customerId, customerId), sql`lower(${assets.serialNo}) = lower(${serial})`, isNull(assets.deletedAt))).limit(1);
  const inForce = and(eq(amcContracts.customerId, customerId), isNull(amcContracts.deletedAt), eq(amcContracts.isDraft, false), sql`${amcContracts.startDate} <= ${today}`, sql`${amcContracts.endDate} >= ${today}`);
  if (asset) {
    const [c] = await db
      .select({ id: amcContracts.id, no: amcContracts.contractNo, endDate: amcContracts.endDate })
      .from(amcContracts)
      .innerJoin(amcContractSites, and(eq(amcContractSites.contractId, amcContracts.id), eq(amcContractSites.siteId, asset.siteId)))
      .where(inForce)
      .orderBy(desc(amcContracts.endDate))
      .limit(1);
    if (c) return { status: 'AMC in force', contract: { ...c, scope: `Site of asset ${asset.code}` } };
  }
  const [c] = await db.select({ id: amcContracts.id, no: amcContracts.contractNo, endDate: amcContracts.endDate }).from(amcContracts).where(inForce).orderBy(desc(amcContracts.endDate)).limit(1);
  return c ? { status: 'Customer has an AMC (check site and category)', contract: { ...c, scope: 'Customer' } } : { status: 'No AMC', contract: null };
}

export function show(r: SerialRow, today: string, erpUrl: string) {
  const w = warrantyNow(r, today);
  const link = (doctype: string, name: string | null) => (name ? `${erpUrl}/app/${doctype.toLowerCase().replace(/ /g, '-')}/${encodeURIComponent(name)}` : null);
  return {
    ...r,
    warrantyStatus: w.status,
    remainingDays: w.remainingDays,
    links: {
      serialNo: r.existsInErpnext ? link('Serial No', r.serialNo) : null,
      salesOrder: link('Sales Order', r.salesOrder),
      deliveryNote: link('Delivery Note', r.deliveryNote),
      salesInvoice: link('Sales Invoice', r.salesInvoice),
    },
    evidence: r.evidence.map((e) => ({ ...e, link: link(e.doctype, e.name) })),
  };
}

/** Full page: ERPNext facts + HelpDesk Pro service history + AMC. */
export async function serialDetail(db: Db, raw: unknown, d: SerialDeps, opts: { refresh?: boolean } = {}) {
  const { row, stale, error } = await lookupSerial(db, raw, d, opts);
  const s = row.serialNo;
  const ticketIds = (
    await db
      .select({ id: tickets.id })
      .from(tickets)
      .where(or(sql`lower(${tickets.serialNo}) = lower(${s})`, sql`exists (select 1 from ${ticketAssets} ta join ${assets} a on a.id = ta.asset_id where ta.ticket_id = ${tickets.id} and lower(a.serial_no) = lower(${s}))`))
  ).map((t) => t.id);
  const workOrders = ticketIds.length
    ? await db
        .select({ id: tickets.id, no: tickets.ticketNo, subject: tickets.subject, status: tickets.status, coverage: tickets.coverage, createdAt: tickets.createdAt, customer: customers.customerName })
        .from(tickets)
        .innerJoin(customers, eq(customers.id, tickets.customerId))
        .where(inArray(tickets.id, ticketIds))
        .orderBy(desc(tickets.createdAt))
    : [];
  const visits = ticketIds.length
    ? await db.select({ id: serviceCalls.id, no: serviceCalls.callNo, date: serviceCalls.scheduledDate, status: serviceCalls.status, ticketId: serviceCalls.ticketId }).from(serviceCalls).where(and(inArray(serviceCalls.ticketId, ticketIds), isNull(serviceCalls.deletedAt))).orderBy(desc(serviceCalls.scheduledDate))
    : [];
  const reports = await db
    .select({ id: serviceReports.id, no: serviceReports.reportNo, status: serviceReports.status, submittedAt: serviceReports.submittedAt, equipmentStatus: serviceReports.equipmentStatus })
    .from(serviceReports)
    .where(
      and(
        isNull(serviceReports.deletedAt),
        or(
          ticketIds.length ? inArray(serviceReports.ticketId, ticketIds) : sql`false`,
          sql`exists (select 1 from ${serviceReportMaterials} m where m.report_id = ${serviceReports.id} and lower(m.serial_no) = lower(${s}))`,
        ),
      ),
    )
    .orderBy(desc(serviceReports.createdAt));
  const localAssets = await db
    .select({ id: assets.id, code: assets.assetCode, customerId: assets.customerId, siteName: sites.siteName, warrantyEnd: assets.warrantyEnd })
    .from(assets)
    .innerJoin(sites, eq(sites.id, assets.siteId))
    .where(and(sql`lower(${assets.serialNo}) = lower(${s})`, isNull(assets.deletedAt)));
  return {
    serial: show(row, d.today, d.erp.url),
    customer: await customerOf(db, row.customerId),
    amc: await amcFor(db, s, row.customerId, d.today),
    history: { workOrders, visits, reports, warrantyComplaints: workOrders.filter((w) => w.coverage === 'Warranty').length },
    assets: localAssets,
    stale,
    error,
  };
}

// ---- Work order check: ownership + coverage suggestion ---------------------------------------------------

export type SerialCheck = {
  found: boolean;
  serialNo: string;
  ownership: SerialSnapshot['ownership'];
  message: string;
  serial: ReturnType<typeof show> | null;
  warrantyStatus: WarrantyStatus | null;
  suggestion: 'Warranty' | 'AMC' | 'Chargeable' | 'Verification Required';
  reason: string;
  snapshot: SerialSnapshot | null;
  error: string;
};

export async function checkSerialForCustomer(db: Db, input: { serial: unknown; customerId: number; amcCovers?: boolean }, d: SerialDeps): Promise<SerialCheck> {
  const serialNo = cleanSerial(input.serial);
  let looked: Awaited<ReturnType<typeof lookupSerial>>;
  try {
    looked = await lookupSerial(db, serialNo, d);
  } catch (e) {
    const msg = e instanceof HttpError ? e.message : 'ERPNext could not be checked.';
    return { found: false, serialNo, ownership: 'Unknown', message: msg, serial: null, warrantyStatus: null, suggestion: 'Verification Required', reason: msg, snapshot: null, error: msg };
  }
  const r = looked.row;
  const view = show(r, d.today, d.erp.url);
  const ownership: SerialSnapshot['ownership'] = !r.customerId ? 'Unknown' : r.customerId === input.customerId ? 'Matches' : 'Other customer';
  const owner = await customerOf(db, r.customerId);
  const message =
    ownership === 'Matches'
      ? r.ownership === 'Returned'
        ? 'Belongs to this customer, but ERPNext shows it was returned.'
        : 'Belongs to this customer (verified on the ERPNext delivery).'
      : ownership === 'Other customer'
        ? `Ownership mismatch: ERPNext delivered this serial number to ${owner?.name ?? r.erpCustomer}, not to the selected customer.`
        : r.erpCustomer
          ? `Delivered to ERPNext customer "${r.erpCustomer}", which is not in HelpDesk Pro.`
          : 'ERPNext has no delivery to a customer for this serial number.';
  let suggestion: SerialCheck['suggestion'];
  let reason: string;
  if (ownership !== 'Matches' || r.ownership === 'Returned') {
    suggestion = 'Verification Required';
    reason = message;
  } else if (view.warrantyStatus === 'Under Warranty') {
    suggestion = 'Warranty';
    reason = `Under warranty till ${r.warrantyExpiry} (${r.warrantySource}).`;
  } else if (view.warrantyStatus === 'Warranty Information Missing') {
    suggestion = 'Verification Required';
    reason = `Warranty dates are missing in ERPNext: ${r.issues.join(' ') || 'check the item and delivery.'}`;
  } else if (input.amcCovers) {
    suggestion = 'AMC';
    reason = `${view.warrantyStatus}; an AMC in force covers this site and category.`;
  } else {
    suggestion = 'Chargeable';
    reason = `${view.warrantyStatus}${r.warrantyExpiry ? ` (expiry ${r.warrantyExpiry})` : ''}; no AMC covers it.`;
  }
  return {
    found: true,
    serialNo: r.serialNo,
    ownership,
    message,
    serial: view,
    warrantyStatus: view.warrantyStatus,
    suggestion,
    reason,
    snapshot: {
      serialNo: r.serialNo,
      itemCode: r.itemCode,
      itemName: r.itemName,
      customer: r.erpCustomer,
      salesOrder: r.salesOrder,
      deliveryNote: r.deliveryNote,
      deliveryDate: r.deliveryDate,
      warrantyStart: r.warrantyStart,
      warrantyExpiry: r.warrantyExpiry,
      warrantyStatus: view.warrantyStatus,
      ownership,
      checkedAt: new Date().toISOString(),
    },
    error: looked.error,
  };
}

// ---- Customer-wise --------------------------------------------------------------------------------

export async function syncCustomerSerials(db: Db, customerId: number, d: SerialDeps, userId: number) {
  const [c] = await db.select({ id: customers.id, erp: customers.erpnextId, name: customers.customerName }).from(customers).where(eq(customers.id, customerId)).limit(1);
  if (!c) throw notFound('Customer');
  const rd = reader(d);
  try {
    const list = await serialsOfCustomer(rd, c.erp);
    let n = 0;
    for (const s of list) {
      const t = await traceSerial(rd, s);
      if (t) {
        await save(db, t);
        n++;
      }
    }
    await db.insert(erpSerialSyncs).values({ customerId, syncedAt: new Date(), serials: n, error: '', byUser: userId }).onConflictDoUpdate({ target: erpSerialSyncs.customerId, set: { syncedAt: new Date(), serials: n, error: '', byUser: userId } });
    return { customerId, serials: n };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await db.insert(erpSerialSyncs).values({ customerId, error: msg.slice(0, 500), byUser: userId }).onConflictDoUpdate({ target: erpSerialSyncs.customerId, set: { error: msg.slice(0, 500), byUser: userId } });
    return erpError(e);
  }
}

export const listSchema = z.object({
  q: z.string().trim().max(140).optional(),
  customerId: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  item: z.string().trim().max(140).optional(),
  itemGroup: z.string().trim().max(140).optional(),
  salesOrder: z.string().trim().max(140).optional(),
  status: z.enum(['Under Warranty', 'Warranty Expired', 'Warranty Not Started', 'Warranty Information Missing', 'Warranty Not Applicable', '']).optional(),
  deliveredFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  deliveredTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  expiryFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  expiryTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(10_000).default(25),
});

/** The register (Customer-wise Serial Number Register): local copy, server-side filters and paging. */
export async function listSerials(db: Db, raw: unknown, today: string) {
  const p = listSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ filters: 'Check the filters.' });
  const q = p.data;
  const conds: SQL[] = [];
  let customerErp: string | null = null;
  if (q.customerId) {
    const [c] = await db.select({ erp: customers.erpnextId }).from(customers).where(eq(customers.id, q.customerId)).limit(1);
    if (!c) throw notFound('Customer');
    customerErp = c.erp;
    // Theirs now, or delivered to them before (shown with an ownership warning)
    conds.push(or(eq(erpSerials.customerId, q.customerId), sql`exists (select 1 from jsonb_array_elements(${erpSerials.evidence}) e where e->>'customer' = ${c.erp})`)!);
  }
  const like = (v: string) => `%${v.replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
  if (q.q) conds.push(or(ilike(erpSerials.serialNo, like(q.q)), ilike(erpSerials.itemCode, like(q.q)), ilike(erpSerials.itemName, like(q.q)), ilike(erpSerials.erpCustomer, like(q.q)))!);
  if (q.item) conds.push(or(ilike(erpSerials.itemCode, like(q.item)), ilike(erpSerials.itemName, like(q.item)))!);
  if (q.itemGroup) conds.push(ilike(erpSerials.itemGroup, like(q.itemGroup)));
  if (q.salesOrder) conds.push(ilike(erpSerials.salesOrder, like(q.salesOrder)));
  if (q.deliveredFrom) conds.push(sql`${erpSerials.deliveryDate} >= ${q.deliveredFrom}`);
  if (q.deliveredTo) conds.push(sql`${erpSerials.deliveryDate} <= ${q.deliveredTo}`);
  if (q.expiryFrom) conds.push(sql`${erpSerials.warrantyExpiry} >= ${q.expiryFrom}`);
  if (q.expiryTo) conds.push(sql`${erpSerials.warrantyExpiry} <= ${q.expiryTo}`);
  if (q.status) conds.push(sql`${statusSql(today)} = ${q.status}`);
  const where = conds.length ? and(...conds) : sql`true`;
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(erpSerials).where(where);
  const rows = await db
    .select({ s: erpSerials, customerName: customers.customerName })
    .from(erpSerials)
    .leftJoin(customers, eq(customers.id, erpSerials.customerId))
    .where(where)
    .orderBy(asc(erpSerials.erpCustomer), asc(erpSerials.itemCode), asc(erpSerials.serialNo))
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  const amc = new Map<string, string>();
  const items = [];
  for (const { s, customerName } of rows) {
    const w = warrantyNow(s, today);
    let amcStatus = amc.get(s.serialNo);
    if (amcStatus === undefined) {
      const a = await amcFor(db, s.serialNo, s.customerId, today);
      amcStatus = a.contract ? `${a.contract.no} (till ${a.contract.endDate})${a.contract.scope === 'Customer' ? ' · customer-level, check site' : ''}` : a.status;
      amc.set(s.serialNo, amcStatus);
    }
    items.push({
      serialNo: s.serialNo,
      itemCode: s.itemCode,
      itemName: s.itemName,
      itemGroup: s.itemGroup,
      customerId: s.customerId,
      customerName: customerName ?? s.erpCustomer,
      erpCustomer: s.erpCustomer,
      ownership: s.ownership,
      ownershipWarning: !!q.customerId && s.customerId !== q.customerId ? `Now with ${customerName ?? s.erpCustomer ?? 'unknown'}` : s.ownership === 'Returned' ? 'Returned' : '',
      salesOrder: s.salesOrder,
      salesOrderDate: s.salesOrderDate,
      deliveryNote: s.deliveryNote,
      deliveryDate: s.deliveryDate,
      warrantyStart: s.warrantyStart,
      warrantyExpiry: s.warrantyExpiry,
      warrantyStatus: w.status,
      remainingDays: w.remainingDays,
      traceStatus: s.traceStatus,
      amcStatus,
      syncedAt: s.syncedAt,
    });
  }
  const [sync] = q.customerId ? await db.select().from(erpSerialSyncs).where(eq(erpSerialSyncs.customerId, q.customerId)).limit(1) : [];
  return { items, total: n, page: q.page, pages: Math.max(1, Math.ceil(n / q.pageSize)), customerErp, sync: sync ?? null };
}
