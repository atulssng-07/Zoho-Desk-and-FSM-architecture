/**
 * Serial number traceability from ERPNext (read-only, backend only, same API key as the rest of the sync).
 *
 * Only PROVEN links are used — never "same customer and same item":
 *  1. Serial and Batch Bundle (ERPNext v15): entries with this serial -> voucher (Delivery Note / Sales Invoice)
 *     and the exact voucher row.
 *  2. The serial no text field of Delivery Note / Sales Invoice rows (older entries, or "use serial no fields"):
 *     the row must contain the serial as a whole token (SN1 does not match SN10).
 *  3. Older ERPNext: Serial No.delivery_document_no / sales_invoice, re-checked the same way.
 * The Sales Order is the "against Sales Order" of the delivery row (Delivery Note Item.against_sales_order,
 * Sales Invoice Item.sales_order). No row link = "Original Sales Order Not Found".
 *
 * Warranty: Serial No.warranty_expiry_date when ERPNext has it; otherwise delivery date + Item warranty period (days),
 * the way ERPNext itself works it out. Nothing known = "Warranty Information Missing" (never assumed in warranty).
 */
import type { ErpnextClient } from '../erpnext/client.js';
import { ErpnextError } from '../erpnext/client.js';
import type { SerialEvidence, WarrantyStatus } from '../db/schema.js';

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
/** "SN1\nSN2, SN3" -> tokens (ERPNext keeps serial numbers one per line). */
export const serialTokens = (text: unknown) =>
  str(text)
    .split(/[\n,]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

export class SerialErpError extends Error {
  constructor(
    message: string,
    public kind: 'connection' | 'permission' | 'config',
  ) {
    super(message);
  }
}

export type Trace = {
  serialNo: string;
  existsInErpnext: boolean;
  itemCode: string;
  itemName: string;
  description: string;
  itemGroup: string;
  brand: string;
  erpStatus: string;
  warehouse: string;
  company: string;
  erpCustomer: string | null;
  ownership: 'Delivered' | 'Returned' | 'Transferred' | 'In stock' | 'Unknown';
  salesOrder: string | null;
  salesOrderDate: string | null;
  salesOrderStatus: string;
  salesOrderQty: number | null;
  salesperson: string;
  deliveryNote: string | null;
  deliveryDate: string | null;
  salesInvoice: string | null;
  invoiceDate: string | null;
  warrantyPeriodDays: number | null;
  warrantyStart: string | null;
  warrantyExpiry: string | null;
  warrantySource: string;
  amcExpiry: string | null;
  traceStatus: 'Verified' | 'Original Sales Order Not Found' | 'Multiple Transactions' | 'Inconsistent' | 'Not Delivered';
  issues: string[];
  evidence: SerialEvidence[];
};

/** A cached reader for one lookup (or one customer fetch): each document is read once. */
/** DocTypes that only add detail: no Read permission on them skips that check (shown as an issue) instead of failing. */
const SOFT = ['Serial No', 'Sales Invoice', 'Sales Invoice Item', 'Warranty Claim'];

export class SerialReader {
  private docs = new Map<string, Promise<Row | null>>();
  /** DocTypes the API user may not read (checks skipped). */
  readonly denied = new Set<string>();
  constructor(private erp: ErpnextClient) {}

  private wrap(err: unknown, what: string): never {
    const m = err instanceof Error ? err.message : String(err);
    if (/HTTP 40[13]/.test(m)) throw new SerialErpError(`ERPNext permission denied for ${what}. Give the HelpDesk Pro API user Read on ${what}.`, 'permission');
    if (/not configured/i.test(m)) throw new SerialErpError(m, 'config');
    throw new SerialErpError(`ERPNext connection failed: ${m.slice(0, 200)}`, 'connection');
  }

  /** One document, or null if it does not exist. */
  doc(doctype: string, name: string): Promise<Row | null> {
    const k = `${doctype}|${name}`;
    if (!this.docs.has(k))
      this.docs.set(
        k,
        this.erp.getDoc(doctype, name).catch((e) => {
          if (e instanceof ErpnextError && /HTTP 404/.test(e.message)) return null;
          if (e instanceof ErpnextError && /HTTP 403/.test(e.message) && SOFT.includes(doctype)) {
            this.denied.add(doctype);
            return null;
          }
          return this.wrap(e, doctype);
        }),
      );
    return this.docs.get(k)!;
  }

  /** A list; a DocType or field this ERPNext does not have gives an empty list (older / newer versions). */
  async list(doctype: string, fields: string[], filters: unknown[], optional = false, parentDoctype?: string): Promise<Row[]> {
    const out: Row[] = [];
    try {
      for await (const r of this.erp.list(doctype, fields, filters, 'modified desc', parentDoctype)) {
        out.push(r);
        if (out.length >= 500) break;
      }
    } catch (e) {
      const m = e instanceof Error ? e.message : '';
      if (/HTTP 403/.test(m) && (SOFT.includes(doctype) || (parentDoctype && SOFT.includes(parentDoctype)))) {
        this.denied.add(doctype);
        return [];
      }
      if (optional && /HTTP (404|417|422)|DoesNotExist|not permitted in query|Unknown column|DataError/i.test(m)) return [];
      this.wrap(e, parentDoctype ?? doctype);
    }
    return out;
  }
}

type Event = SerialEvidence & { row: Row | null; doc: Row };

/** Rows of a sales document that carry this serial (by bundle, or by the serial no text). */
function rowsWithSerial(doc: Row, serial: string, bundle?: { name: string; detail: string }) {
  const items = (doc.items as Row[] | undefined) ?? [];
  if (bundle) {
    const r = items.find((i) => str(i.name) === bundle.detail || str(i.serial_and_batch_bundle) === bundle.name);
    return r ? [r] : [];
  }
  return items.filter((i) => serialTokens(i.serial_no).includes(serial.toLowerCase()));
}

/** The serial as ERPNext writes it (case), from the delivery row that holds it. */
function canonical(events: Event[], serial: string) {
  for (const e of events)
    for (const t of str(e.row?.serial_no).split(/[\n,]+/).map((x) => x.trim()))
      if (t.toLowerCase() === serial.toLowerCase()) return t;
  return serial;
}

export function warrantyOf(t: Pick<Trace, 'warrantyStart' | 'warrantyExpiry' | 'warrantyPeriodDays' | 'issues'>, today: string, notApplicable: boolean): { status: WarrantyStatus; remainingDays: number | null } {
  if (notApplicable) return { status: 'Warranty Not Applicable', remainingDays: null };
  if (!t.warrantyExpiry) return { status: 'Warranty Information Missing', remainingDays: null };
  if (t.warrantyStart && t.warrantyExpiry < t.warrantyStart) return { status: 'Warranty Information Missing', remainingDays: null };
  if (t.warrantyStart && t.warrantyStart > today) return { status: 'Warranty Not Started', remainingDays: null };
  const ms = Date.parse(`${t.warrantyExpiry}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`);
  const days = Math.round(ms / 86_400_000);
  return days >= 0 ? { status: 'Under Warranty', remainingDays: days } : { status: 'Warranty Expired', remainingDays: days };
}

export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Everything ERPNext can prove about one serial number. null = ERPNext knows nothing about it. */
export async function traceSerial(rd: SerialReader, serialRaw: string): Promise<Trace | null> {
  const serial = serialRaw.trim();
  const issues: string[] = [];
  const sn = await rd.doc('Serial No', serial);

  // Bundles (v15): the bundle rows (Serial and Batch Entry) that hold this serial, then their bundles.
  // Child tables are read directly with their parent DocType: ERPNext 15.12x refuses filters on child rows inside a parent query.
  const entryParents = [...new Set((await rd.list('Serial and Batch Entry', ['parent'], [['serial_no', '=', serial]], true, 'Serial and Batch Bundle')).map((e) => str(e.parent)).filter(Boolean))];
  const bundles: Row[] = [];
  for (const p of entryParents) {
    const b = await rd.doc('Serial and Batch Bundle', p);
    if (b && Number(b.docstatus) === 1 && !Number(b.is_cancelled)) bundles.push(b); // drafts and cancelled bundles prove nothing
  }
  const events: Event[] = [];
  const seen = new Set<string>();
  const add = async (doctype: 'Delivery Note' | 'Sales Invoice', name: string, via: string, bundle?: { name: string; detail: string }) => {
    const key = `${doctype}|${name}`;
    if (seen.has(key)) return;
    const doc = await rd.doc(doctype, name);
    if (!doc || Number(doc.docstatus) !== 1) return; // drafts and cancelled documents prove nothing
    const rows = rowsWithSerial(doc, serial, bundle);
    if (!rows.length) return;
    seen.add(key);
    const row = rows[0]!;
    events.push({
      doctype,
      name,
      date: day(doc.posting_date),
      customer: str(doc.customer) || null,
      isReturn: !!Number(doc.is_return),
      docstatus: 1,
      status: str(doc.status),
      via,
      salesOrder: str(doctype === 'Delivery Note' ? row.against_sales_order : row.sales_order) || null,
      row,
      doc,
    });
  };
  for (const b of bundles) {
    const vt = str(b.voucher_type);
    if (vt === 'Delivery Note' || vt === 'Sales Invoice') await add(vt, str(b.voucher_no), `Serial and Batch Bundle ${str(b.name)}`, { name: str(b.name), detail: str(b.voucher_detail_no) });
  }
  // Serial no text on sales rows (checked token by token)
  for (const [dt, child] of [['Delivery Note', 'Delivery Note Item'], ['Sales Invoice', 'Sales Invoice Item']] as const) {
    const hits = await rd.list(child, ['parent'], [['serial_no', 'like', `%${serial}%`]], true, dt);
    for (const p of new Set(hits.map((h) => str(h.parent)).filter(Boolean))) await add(dt, p, 'serial no on the item row');
  }
  // Older ERPNext keeps the delivery on the Serial No itself
  if (sn) {
    const dType = str(sn.delivery_document_type);
    if ((dType === 'Delivery Note' || dType === 'Sales Invoice') && sn.delivery_document_no) await add(dType, str(sn.delivery_document_no), 'Serial No delivery document');
    if (sn.sales_invoice) await add('Sales Invoice', str(sn.sales_invoice), 'Serial No sales invoice');
  }
  if (!sn && !events.length) {
    if (rd.denied.size) throw new SerialErpError(`Not found, but ERPNext did not let HelpDesk Pro read: ${[...rd.denied].join(', ')}. Give the API user Read on them and search again.`, 'permission');
    return null;
  }

  events.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.name.localeCompare(b.name));
  const dns = events.filter((e) => e.doctype === 'Delivery Note');
  const outward = (dns.length ? dns : events).filter((e) => !e.isReturn);
  const last = (dns.length ? dns : events).at(-1) ?? null;
  const original = outward[0] ?? null;
  const current = [...outward].reverse()[0] ?? null;

  // Ownership
  let ownership: Trace['ownership'] = 'Unknown';
  let erpCustomer: string | null = null;
  if (last?.isReturn) {
    ownership = 'Returned';
    erpCustomer = last.customer;
    issues.push(`Returned on ${last.doctype} ${last.name} (${last.date ?? 'no date'}).`);
  } else if (current) {
    erpCustomer = current.customer;
    const customers = new Set(outward.map((e) => e.customer));
    ownership = customers.size > 1 ? 'Transferred' : 'Delivered';
    if (customers.size > 1) issues.push(`Delivered to more than one customer: ${[...customers].join(', ')}. The latest delivery is used.`);
  } else if (sn && str(sn.warehouse)) ownership = 'In stock';
  const snCustomer = sn ? str(sn.customer) || null : null;
  if (snCustomer && erpCustomer && snCustomer !== erpCustomer) issues.push(`ERPNext Serial No says customer "${snCustomer}" but the latest delivery went to "${erpCustomer}".`);
  if (!erpCustomer && snCustomer) erpCustomer = snCustomer;

  // Original Sales Order: only from the delivery row link
  const soNames = [...new Set(outward.map((e) => e.salesOrder).filter((x): x is string => !!x))];
  const soName = original?.salesOrder ?? null;
  let so: Row | null = null;
  if (soName) so = await rd.doc('Sales Order', soName);
  const soRow = so && original ? (((so.items as Row[] | undefined) ?? []).find((r) => str(r.name) === str(original.row?.so_detail)) ?? ((so.items as Row[] | undefined) ?? []).find((r) => str(r.item_code) === str(original.row?.item_code)) ?? null) : null;
  const salesperson = so ? (((so.sales_team as Row[] | undefined) ?? []).map((t) => str(t.sales_person)).filter(Boolean).join(', ') || str(so.owner)) : '';

  // Invoice: one that carries the serial, or that is made from the same Delivery Note row
  const inv = events.find((e) => e.doctype === 'Sales Invoice' && !e.isReturn) ?? null;

  // Item master
  const itemCode = str(sn?.item_code) || str(original?.row?.item_code) || str(current?.row?.item_code);
  const item = itemCode ? await rd.doc('Item', itemCode) : null;
  const periodRaw = item ? item.warranty_period : sn?.warranty_period;
  const periodDays = periodRaw === null || periodRaw === undefined || str(periodRaw).trim() === '' ? null : Number.isFinite(Number(periodRaw)) ? Number(periodRaw) : null;

  // Warranty dates
  const deliveryDate = current?.doctype === 'Delivery Note' ? current.date : (dns.filter((e) => !e.isReturn).at(-1)?.date ?? null);
  let warrantyStart = deliveryDate ?? (current?.date ?? null);
  let warrantyExpiry: string | null = null;
  let warrantySource = '';
  const snExpiry = day(sn?.warranty_expiry_date);
  if (snExpiry) {
    warrantyExpiry = snExpiry;
    warrantySource = 'ERPNext Serial No (Warranty Expiry Date)';
  } else if (warrantyStart && periodDays && periodDays > 0) {
    warrantyExpiry = addDays(warrantyStart, periodDays);
    warrantySource = `Item warranty period (${periodDays} days) from ${current?.doctype === 'Delivery Note' ? 'delivery' : 'invoice'} date`;
  }
  if (!warrantyStart && warrantyExpiry && periodDays) warrantyStart = addDays(warrantyExpiry, -periodDays);
  if (!warrantyExpiry) issues.push(periodDays === 0 ? 'Item has no warranty period (0 days).' : !warrantyStart ? 'No delivery found, so the warranty start is not known.' : 'Item has no warranty period in ERPNext and the Serial No has no warranty expiry date.');
  if (warrantyStart && warrantyExpiry && warrantyExpiry < warrantyStart) issues.push(`Warranty expiry ${warrantyExpiry} is before the start ${warrantyStart}: check the dates in ERPNext.`);

  let traceStatus: Trace['traceStatus'];
  if (!outward.length && !last) traceStatus = 'Not Delivered';
  else if (snCustomer && erpCustomer && snCustomer !== erpCustomer && !issues.some((i) => i.startsWith('Delivered to more'))) traceStatus = 'Inconsistent';
  else if (soNames.length > 1) {
    traceStatus = 'Multiple Transactions';
    issues.push(`Delivered against more than one Sales Order: ${soNames.join(', ')}. The first one is shown as the original.`);
  } else if (!soName) traceStatus = 'Original Sales Order Not Found';
  else traceStatus = 'Verified';
  if (!soName && outward.length) issues.push('Original Sales Order Not Found: the delivery row has no "against Sales Order" link.');
  if (soName && !so) issues.push(`Sales Order ${soName} is linked but could not be read in ERPNext.`);

  const evidence: SerialEvidence[] = events.map(({ row: _r, doc: _d, ...e }) => e);
  if (so) evidence.unshift({ doctype: 'Sales Order', name: soName!, date: day(so.transaction_date), customer: str(so.customer) || null, docstatus: Number(so.docstatus), status: str(so.status), via: `against Sales Order on ${original!.doctype} ${original!.name}` });
  if (sn) evidence.unshift({ doctype: 'Serial No', name: str(sn.name) || serial, date: day(sn.creation), customer: snCustomer, status: str(sn.status), via: 'ERPNext Serial No' });
  for (const w of await rd.list('Warranty Claim', ['name', 'complaint_date', 'status', 'customer', 'warranty_amc_status'], [['serial_no', '=', serial]], true))
    evidence.push({ doctype: 'Warranty Claim', name: str(w.name), date: day(w.complaint_date), customer: str(w.customer) || null, status: [str(w.status), str(w.warranty_amc_status)].filter(Boolean).join(' · '), via: 'Warranty Claim serial no' });

  if (rd.denied.size) issues.push(`Some checks were skipped: the ERPNext API user has no Read on ${[...rd.denied].join(', ')}.`);
  return {
    serialNo: str(sn?.name) || canonical(events, serial),
    existsInErpnext: !!sn,
    itemCode,
    itemName: str(item?.item_name) || str(sn?.item_name) || str(original?.row?.item_name),
    description: str(item?.description) || str(sn?.description) || str(original?.row?.description),
    itemGroup: str(item?.item_group) || str(sn?.item_group),
    brand: str(item?.brand) || str(sn?.brand),
    erpStatus: str(sn?.status),
    warehouse: str(sn?.warehouse),
    company: str(sn?.company) || str(original?.doc.company),
    erpCustomer,
    ownership,
    salesOrder: soName,
    salesOrderDate: so ? day(so.transaction_date) : null,
    salesOrderStatus: so ? str(so.status) : '',
    salesOrderQty: soRow ? Number(soRow.qty) : null,
    salesperson,
    deliveryNote: current?.doctype === 'Delivery Note' ? current.name : (dns.filter((e) => !e.isReturn).at(-1)?.name ?? null),
    deliveryDate,
    salesInvoice: inv?.name ?? null,
    invoiceDate: inv?.date ?? null,
    warrantyPeriodDays: periodDays,
    warrantyStart,
    warrantyExpiry,
    warrantySource,
    amcExpiry: day(sn?.amc_expiry_date),
    traceStatus,
    issues,
    evidence,
  };
}

/** Serial numbers on this customer's submitted Delivery Notes (rows and bundles). */
export async function serialsOfCustomer(rd: SerialReader, erpCustomer: string, limit = 2000): Promise<string[]> {
  const out = new Set<string>();
  const notes = await rd.list('Delivery Note', ['name'], [['customer', '=', erpCustomer], ['docstatus', '=', 1]]);
  for (const n of notes) {
    const doc = await rd.doc('Delivery Note', str(n.name));
    for (const row of (doc?.items as Row[] | undefined) ?? []) {
      for (const t of str(row.serial_no).split(/[\n,]+/).map((x) => x.trim()).filter(Boolean)) out.add(t);
      if (row.serial_and_batch_bundle) {
        const b = await rd.doc('Serial and Batch Bundle', str(row.serial_and_batch_bundle));
        for (const e of (b?.entries as Row[] | undefined) ?? []) if (e.serial_no) out.add(str(e.serial_no));
      }
      if (out.size >= limit) return [...out];
    }
  }
  return [...out];
}
