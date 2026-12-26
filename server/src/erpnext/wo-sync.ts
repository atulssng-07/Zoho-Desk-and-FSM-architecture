/**
 * Two-way work order sync with ERPNext — Phase 1: HelpDesk Pro → ERPNext Maintenance Visit.
 *
 * One HelpDesk Pro work order = one ERPNext Maintenance Visit. The link is permanent:
 *   tickets.erp_mv_name (unique)  ↔  Maintenance Visit.custom_hdp_work_order (the WO number).
 * Before creating a visit we look for one that already carries the WO number, so a retry,
 * a crash between "created in ERPNext" and "saved here", or a double run never makes two.
 *
 * Change detection: the fields we send are built from the database and hashed. A different
 * hash = something changed in HelpDesk Pro (status, engineer, visit date, charge…), however
 * it changed. The worker runs every 2 minutes and right after any change; ERPNext being down
 * never blocks work here — the visit is sent when ERPNext is back (retry with back-off).
 *
 * Maintenance Visit rules (ERPNext v15): customer, company, date, completion status,
 * maintenance type and one Purposes row (Sales Person + Work Done) are required; it is
 * submittable. The visit stays Draft while the work order is open and is submitted when the
 * work order is Resolved or Closed. Our custom fields are "Allow on Submit", so later
 * changes (Resolved → Closed, a reopen) still reach the submitted visit.
 *
 * Ownership (Phase 1): for work orders created in HelpDesk Pro, HelpDesk Pro owns every
 * field it sends. If someone changed one of them in ERPNext since our last write, the
 * HelpDesk Pro value is applied, the ERPNext value is kept in the sync log and the row is
 * flagged as a conflict for an administrator to review — never a silent overwrite.
 * ERPNext fields we do not send are never touched. The Customer master is never written.
 */
import { createHash } from 'node:crypto';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import type { ErpnextSettings } from '../config.js';
import { appSettings, erpWoSyncLog, TICKET_STATUSES } from '../db/schema.js';
import { ErpnextClient, ErpnextError, ErpnextWriteError, type FetchFn } from './client.js';
import { erpnextDateTime } from './sync.js';
import { HttpError } from '../lib/errors.js';

export const MV = 'Maintenance Visit';
const BATCH = 60;

// ---------------------------------------------------------------- settings

export type WoSettings = {
  enabled: boolean;
  /** Work orders created from this moment are sent; older ones only after the initial sync. */
  syncFrom: string | null;
  company: string;
  /** Sales Person used when the engineer has none in ERPNext (the Purposes row needs one). */
  salesPerson: string;
  maintenanceType: 'Breakdown' | 'Unscheduled';
  fieldsReadyAt: string | null;
};
export type WoState = { lastRunAt: string | null; lastSuccessAt: string | null; connectionOk: boolean | null; connectionMessage: string };

const DEFAULTS: WoSettings = { enabled: false, syncFrom: null, company: '', salesPerson: '', maintenanceType: 'Breakdown', fieldsReadyAt: null };
const STATE0: WoState = { lastRunAt: null, lastSuccessAt: null, connectionOk: null, connectionMessage: '' };

async function readJson<T>(db: Db, key: string, dflt: T): Promise<T> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.key, key));
  if (!row) return { ...dflt };
  try {
    return { ...dflt, ...(JSON.parse(row.value) as Partial<T>) };
  } catch {
    return { ...dflt };
  }
}
async function writeJson(db: Db, key: string, value: unknown) {
  const v = JSON.stringify(value);
  await db.insert(appSettings).values({ key, value: v }).onConflictDoUpdate({ target: appSettings.key, set: { value: v, updatedAt: new Date() } });
}
export const getWoSettings = (db: Db) => readJson<WoSettings>(db, 'erp_wo_sync', DEFAULTS);
export const getWoState = (db: Db) => readJson<WoState>(db, 'erp_wo_sync_state', STATE0);
const setWoState = async (db: Db, patch: Partial<WoState>) => writeJson(db, 'erp_wo_sync_state', { ...(await getWoState(db)), ...patch });

export async function saveWoSettings(db: Db, raw: Record<string, unknown>) {
  const cur = await getWoSettings(db);
  const next: WoSettings = { ...cur };
  if (typeof raw.company === 'string') next.company = raw.company.trim().slice(0, 140);
  if (typeof raw.salesPerson === 'string') next.salesPerson = raw.salesPerson.trim().slice(0, 140);
  if (raw.maintenanceType === 'Breakdown' || raw.maintenanceType === 'Unscheduled') next.maintenanceType = raw.maintenanceType;
  if (typeof raw.enabled === 'boolean') {
    if (raw.enabled) {
      const missing = [!next.fieldsReadyAt && 'prepare ERPNext (add the HelpDesk fields)', !next.company && 'choose the company', !next.salesPerson && 'choose the default Sales Person'].filter(Boolean);
      if (missing.length) throw new HttpError(400, `Before switching the sync on: ${missing.join(', ')}.`);
      // Sync starts now: older work orders wait for the initial sync (preview + confirm)
      if (!next.syncFrom) next.syncFrom = new Date().toISOString();
    }
    next.enabled = raw.enabled;
  }
  await writeJson(db, 'erp_wo_sync', next);
  return next;
}

// ---------------------------------------------------------------- field mapping (central)

export const HDP_STATUSES = TICKET_STATUSES;
/** HelpDesk Pro status → ERPNext Maintenance Visit. The exact status lives in custom_hdp_status. */
export function statusToErp(status: string) {
  const done = status === 'Resolved' || status === 'Closed';
  return { completion_status: done ? 'Fully Completed' : 'Partially Completed', submit: done };
}

type CF = { fieldname: string; label: string; fieldtype: string; options?: string; in_list_view?: 1; in_standard_filter?: 1; search_index?: 1; read_only?: 1; no_copy?: 1; collapsible?: 1 };
/** The custom fields HelpDesk Pro adds to Maintenance Visit (Prepare ERPNext), in form order. */
export const CUSTOM_FIELDS: CF[] = [
  { fieldname: 'custom_hdp_section', label: 'HelpDesk Pro', fieldtype: 'Section Break' },
  { fieldname: 'custom_hdp_work_order', label: 'HelpDesk Work Order', fieldtype: 'Data', in_list_view: 1, in_standard_filter: 1, search_index: 1, read_only: 1, no_copy: 1 },
  { fieldname: 'custom_hdp_status', label: 'HelpDesk Status', fieldtype: 'Select', options: ['', ...TICKET_STATUSES].join('\n'), in_list_view: 1, in_standard_filter: 1 },
  { fieldname: 'custom_hdp_priority', label: 'Priority', fieldtype: 'Select', options: '\nP1\nP2\nP3\nP4', in_standard_filter: 1 },
  { fieldname: 'custom_hdp_subject', label: 'Subject', fieldtype: 'Data' },
  { fieldname: 'custom_hdp_category', label: 'Category', fieldtype: 'Data', in_standard_filter: 1 },
  { fieldname: 'custom_hdp_subcategory', label: 'Sub-category', fieldtype: 'Data' },
  { fieldname: 'custom_hdp_project', label: 'Project', fieldtype: 'Link', options: 'Project', in_standard_filter: 1 },
  { fieldname: 'custom_hdp_col1', label: '', fieldtype: 'Column Break' },
  { fieldname: 'custom_hdp_engineer', label: 'Engineer', fieldtype: 'Data' },
  { fieldname: 'custom_hdp_site', label: 'Site', fieldtype: 'Data' },
  { fieldname: 'custom_hdp_asset', label: 'Asset', fieldtype: 'Small Text' },
  { fieldname: 'custom_hdp_serial_no', label: 'Serial No', fieldtype: 'Data' },
  { fieldname: 'custom_hdp_created_on', label: 'Logged On', fieldtype: 'Datetime' },
  { fieldname: 'custom_hdp_visit_date', label: 'Scheduled Visit', fieldtype: 'Date' },
  { fieldname: 'custom_hdp_resolved_on', label: 'Resolved On', fieldtype: 'Datetime' },
  { fieldname: 'custom_hdp_section2', label: 'HelpDesk Details', fieldtype: 'Section Break', collapsible: 1 },
  { fieldname: 'custom_hdp_description', label: 'Problem Description', fieldtype: 'Small Text' },
  { fieldname: 'custom_hdp_resolution', label: 'Resolution', fieldtype: 'Small Text' },
  { fieldname: 'custom_hdp_col2', label: '', fieldtype: 'Column Break' },
  { fieldname: 'custom_hdp_service_charge', label: 'Service Charge', fieldtype: 'Currency' },
  { fieldname: 'custom_hdp_remarks', label: 'Customer Remarks', fieldtype: 'Small Text' },
  { fieldname: 'custom_hdp_source', label: 'Created In', fieldtype: 'Select', options: '\nHelpDesk Pro\nERPNext', in_standard_filter: 1 },
  { fieldname: 'custom_hdp_synced_on', label: 'Last Synced', fieldtype: 'Datetime', read_only: 1, no_copy: 1 },
];
const BREAKS = new Set(['Section Break', 'Column Break']);

/** For the admin page: what goes where, and which system owns it. */
export const FIELD_MAP = [
  { info: 'Work order number', erp: 'custom_hdp_work_order', owner: 'HelpDesk Pro', note: 'Permanent link; never changes' },
  { info: 'Customer', erp: 'customer', owner: 'ERPNext (master)', note: 'Sent as the ERPNext Customer ID; the customer is never created or changed' },
  { info: 'Contact person / mobile', erp: 'contact_person, contact_mobile', owner: 'HelpDesk Pro', note: 'Only a contact of the same customer synced from ERPNext' },
  { info: 'Site (+ floor)', erp: 'custom_hdp_site, customer_address', owner: 'HelpDesk Pro', note: 'Address only when the site is the customer’s ERPNext address' },
  { info: 'Project', erp: 'custom_hdp_project', owner: 'HelpDesk Pro', note: 'Only an ERPNext Project' },
  { info: 'Asset / serial number', erp: 'custom_hdp_asset, custom_hdp_serial_no', owner: 'HelpDesk Pro', note: '' },
  { info: 'Category / sub-category', erp: 'custom_hdp_category, custom_hdp_subcategory', owner: 'HelpDesk Pro', note: '' },
  { info: 'Subject / problem', erp: 'custom_hdp_subject, custom_hdp_description, Purposes → Description', owner: 'Source system', note: '' },
  { info: 'Priority', erp: 'custom_hdp_priority', owner: 'HelpDesk Pro', note: '' },
  { info: 'Engineer', erp: 'custom_hdp_engineer, Purposes → Sales Person', owner: 'HelpDesk Pro', note: 'Sales Person linked to the engineer’s Employee, else the default' },
  { info: 'Logged on / visit date', erp: 'custom_hdp_created_on, custom_hdp_visit_date, mntc_date', owner: 'HelpDesk Pro', note: '' },
  { info: 'Status', erp: 'custom_hdp_status, completion_status, docstatus', owner: 'Two-way, mapped', note: 'Open → Draft, Partially Completed · Resolved/Closed → Submitted, Fully Completed · exact status in HelpDesk Status' },
  { info: 'Resolution / work done', erp: 'custom_hdp_resolution, Purposes → Work Done', owner: 'HelpDesk Pro', note: '' },
  { info: 'Service charge', erp: 'custom_hdp_service_charge', owner: 'HelpDesk Pro', note: 'After the existing approval rules' },
  { info: 'Customer remarks', erp: 'custom_hdp_remarks, customer_feedback', owner: 'HelpDesk Pro', note: 'From the feedback form' },
  { info: 'Resolved on', erp: 'custom_hdp_resolved_on', owner: 'HelpDesk Pro', note: '' },
];

// ---------------------------------------------------------------- payload

type Row = Record<string, unknown>;
type Payload = {
  std: Row; // standard fields: sent while the visit is Draft
  custom: Row; // our custom fields: sent always (Allow on Submit)
  purpose: { description: string; work_done: string; employee: string };
  submit: boolean;
};
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const clip = (v: unknown, n: number) => str(v).replace(/\s+\n/g, '\n').trim().slice(0, n);

function eligibleSql(s: WoSettings): SQL {
  const from = s.syncFrom ? sql`or t.created_at >= ${s.syncFrom}::timestamptz` : sql``;
  return sql`t.erp_source = 'helpdesk' and (t.erp_mv_name is not null or t.erp_include ${from})`;
}

/** Everything the visit needs, for the eligible work orders (or one), in one query. */
async function payloadRows(db: Db, s: WoSettings, tz: string, ticketId?: number): Promise<Row[]> {
  const one = ticketId ? sql`and t.id = ${ticketId}` : sql``;
  const r = await db.execute(sql`
    select t.id, t.ticket_no, t.status, t.priority, t.subject, t.description, t.created_at, t.resolved_at,
      t.resolution_notes, t.feedback_comment, t.serial_no, t.customer_id,
      t.erp_mv_name, t.erp_sync_status, t.erp_payload_hash, t.erp_attempt_hash, t.erp_attempts, t.erp_next_retry_at, t.erp_pushed, t.erp_docstatus,
      coalesce(t.service_charge, (select sum(sc.actual_charge) from service_calls sc where sc.ticket_id = t.id and sc.status = 'Completed')) as charge,
      c.erpnext_id as customer_erp,
      case when ct.customer_id = t.customer_id then ct.erpnext_id end as contact_erp,
      coalesce(nullif(t.caller_mobile, ''), ct.mobile, '') as mobile,
      s.site_name, case when s.customer_id = t.customer_id then s.erpnext_address_id end as address_erp, fl.name as floor,
      cat.category_name as category, sub.category_name as subcategory, p.name as project,
      (select string_agg(coalesce(nullif(a.asset_code, ''), a.category) || coalesce(' · ' || nullif(a.brand, ''), '') || coalesce(' ' || nullif(a.model_no, ''), ''), ', ' order by a.id)
         from ticket_assets ta join assets a on a.id = ta.asset_id where ta.ticket_id = t.id) as assets,
      (select string_agg(a.serial_no, ', ' order by a.id) from ticket_assets ta join assets a on a.id = ta.asset_id where ta.ticket_id = t.id and a.serial_no <> '') as asset_serials,
      (select to_char(max(sc.scheduled_date), 'YYYY-MM-DD') from service_calls sc where sc.ticket_id = t.id and sc.status <> 'Cancelled') as visit_date,
      (select string_agg(distinct e.engineer_name, ', ') from service_calls sc join call_engineers ce on ce.call_id = sc.id join engineers e on e.id = ce.engineer_id
         where sc.ticket_id = t.id and sc.status <> 'Cancelled') as engineers,
      (select e.erpnext_employee_id from service_calls sc join call_engineers ce on ce.call_id = sc.id join engineers e on e.id = ce.engineer_id
         where sc.ticket_id = t.id and sc.status <> 'Cancelled' and ce.is_lead order by sc.scheduled_date desc nulls last, sc.id desc limit 1) as lead_employee,
      (select string_agg(sc.work_done, E'\n' order by sc.id) from service_calls sc where sc.ticket_id = t.id and sc.status = 'Completed' and sc.work_done <> '') as work_done,
      to_char(t.created_at at time zone ${tz}, 'YYYY-MM-DD') as created_day
    from tickets t
      join customers c on c.id = t.customer_id
      left join contacts ct on ct.id = t.contact_id
      left join sites s on s.id = t.site_id
      left join site_floors fl on fl.id = t.floor_id
      left join ticket_categories cat on cat.id = t.category_id
      left join ticket_categories sub on sub.id = t.subcategory_id
      left join erp_projects p on p.name = t.project_id
    where ${eligibleSql(s)} ${one}
    order by t.id`);
  return r.rows as Row[];
}

function payloadOf(r: Row, s: WoSettings, tz: string): Payload {
  const { completion_status, submit } = statusToErp(str(r.status));
  const resolution = clip(r.resolution_notes, 2000) || clip(r.work_done, 2000);
  const dt = (v: unknown) => (v ? erpnextDateTime(new Date(v as string), tz) : '');
  const custom: Row = {
    custom_hdp_work_order: str(r.ticket_no),
    custom_hdp_status: str(r.status),
    custom_hdp_priority: str(r.priority),
    custom_hdp_subject: clip(r.subject, 140),
    custom_hdp_category: str(r.category),
    custom_hdp_subcategory: str(r.subcategory),
    custom_hdp_project: str(r.project),
    custom_hdp_engineer: clip(r.engineers, 140),
    custom_hdp_site: clip([r.site_name, r.floor].filter(Boolean).join(' · '), 140),
    custom_hdp_asset: clip(r.assets, 1000),
    custom_hdp_serial_no: clip(str(r.serial_no) || str(r.asset_serials), 140),
    custom_hdp_created_on: dt(r.created_at),
    custom_hdp_visit_date: str(r.visit_date),
    custom_hdp_resolved_on: dt(r.resolved_at),
    custom_hdp_description: clip(r.description, 2000),
    custom_hdp_resolution: resolution,
    custom_hdp_service_charge: r.charge === null || r.charge === undefined ? 0 : Number(r.charge),
    custom_hdp_remarks: clip(r.feedback_comment, 1000),
    custom_hdp_source: 'HelpDesk Pro',
  };
  const std: Row = {
    customer: str(r.customer_erp),
    company: s.company,
    maintenance_type: s.maintenanceType,
    mntc_date: str(r.visit_date) || str(r.created_day),
    completion_status,
    contact_person: str(r.contact_erp),
    contact_mobile: clip(r.mobile, 40),
    customer_address: str(r.address_erp),
    customer_feedback: clip(r.feedback_comment, 1000),
  };
  const purpose = {
    description: clip(`${str(r.subject)}${r.description ? `\n${str(r.description)}` : ''}`, 2000),
    work_done: resolution || `Work order ${str(r.ticket_no)}: ${str(r.status)}`,
    employee: str(r.lead_employee),
  };
  return { std, custom, purpose, submit };
}
const hashOf = (p: Payload) => createHash('sha256').update(JSON.stringify(p)).digest('hex');

// ---------------------------------------------------------------- worker

export type WoDeps = { db: Db; erp: ErpnextSettings; tz: string; fetchFn?: FetchFn; sleep?: (ms: number) => Promise<void> };
type Result = { processed: number; created: number; linked: number; updated: number; failed: number; skipped: number; conflicts: number; stoppedBy?: string };

let busy: Promise<Result> | null = null;
/** Run one sync pass (never two at once). */
export function runWoSync(deps: WoDeps, opts: { ticketId?: number; force?: boolean } = {}): Promise<Result> {
  if (busy) return busy.then(() => runWoSync(deps, opts));
  busy = pass(deps, opts).finally(() => {
    busy = null;
  });
  return busy;
}

function due(r: Row, hash: string, now: number, force: boolean): boolean {
  if (force) return true;
  const st = r.erp_sync_status as string | null;
  if (st === null || st === 'pending') return true;
  if (st === 'failed') {
    if (r.erp_next_retry_at) return new Date(r.erp_next_retry_at as string).getTime() <= now;
    return hash !== r.erp_attempt_hash; // a data error: send again only when the data changed
  }
  if (st === 'skipped' || st === 'conflict') return hash !== r.erp_attempt_hash; // blocked until the data changes (or Retry)
  return hash !== r.erp_payload_hash; // synced / conflict: only when something changed
}

async function pass(deps: WoDeps, opts: { ticketId?: number; force?: boolean }): Promise<Result> {
  const { db } = deps;
  const s = await getWoSettings(db);
  const res: Result = { processed: 0, created: 0, linked: 0, updated: 0, failed: 0, skipped: 0, conflicts: 0 };
  if (!s.enabled) return { ...res, stoppedBy: 'The sync is switched off' };
  const client = new ErpnextClient(deps.erp, deps.fetchFn, deps.sleep);
  if (!client.isConfigured()) return { ...res, stoppedBy: 'ERPNext is not configured' };
  const rows = await payloadRows(db, s, deps.tz, opts.ticketId);
  const now = Date.now();
  const work = rows
    .map((r) => ({ r, p: payloadOf(r, s, deps.tz) }))
    .map((x) => ({ ...x, hash: hashOf(x.p) }))
    .filter((x) => due(x.r, x.hash, now, !!opts.force))
    .slice(0, BATCH);
  await setWoState(db, { lastRunAt: new Date().toISOString() });
  const people = new SalesPeople(client);
  for (const w of work) {
    res.processed++;
    const out = await pushOne(deps, client, s, people, w.r, w.p, w.hash);
    res[out]++;
    if (out === 'failed' && lastRetryable) {
      // ERPNext unreachable / busy: stop here, the rest waits for the next pass
      res.stoppedBy = lastRetryable;
      await setWoState(db, { connectionOk: false, connectionMessage: lastRetryable });
      return res;
    }
  }
  if (res.processed && res.processed > res.failed) await setWoState(db, { connectionOk: true, connectionMessage: '', lastSuccessAt: new Date().toISOString() });
  return res;
}
let lastRetryable = '';

/** Engineer (ERPNext Employee) → Sales Person, read once per pass. */
class SalesPeople {
  private map: Map<string, string> | null = null;
  constructor(private readonly client: ErpnextClient) {}
  async forEmployee(employee: string): Promise<string> {
    if (!employee) return '';
    if (!this.map) {
      this.map = new Map();
      try {
        for await (const sp of this.client.list('Sales Person', ['name', 'employee', 'enabled'], [['employee', 'is', 'set']])) {
          if (sp.employee && sp.enabled !== 0) this.map.set(str(sp.employee), str(sp.name));
        }
      } catch {
        /* no access to Sales Person: the default is used */
      }
    }
    return this.map.get(employee) ?? '';
  }
}

async function log(db: Db, row: typeof erpWoSyncLog.$inferInsert) {
  await db.insert(erpWoSyncLog).values(row);
}

const norm = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'number' ? String(Number(v)) : String(v).replace(/\r\n/g, '\n').trim());

async function pushOne(deps: WoDeps, client: ErpnextClient, s: WoSettings, people: SalesPeople, r: Row, p: Payload, hash: string): Promise<'created' | 'linked' | 'updated' | 'failed' | 'skipped' | 'conflicts'> {
  const { db } = deps;
  lastRetryable = '';
  const ticketId = Number(r.id);
  const customerId = Number(r.customer_id);
  const wo = str(r.ticket_no);
  let mvName = (r.erp_mv_name as string | null) ?? '';
  const attempt = Number(r.erp_attempts ?? 0) + 1;

  const fail = async (err: unknown, operation: string) => {
    const retryable = err instanceof ErpnextWriteError ? err.retryable : !(err instanceof ErpnextError) || /reach|timeout|HTTP 5\d\d|429/i.test(String((err as Error).message));
    const message = err instanceof Error ? err.message : String(err);
    const wait = retryable ? Math.min(60, 2 ** Math.min(attempt - 1, 6)) : 0;
    const next = retryable ? new Date(Date.now() + wait * 60_000) : null;
    if (retryable) lastRetryable = message;
    await db.execute(sql`update tickets set erp_sync_status = 'failed', erp_sync_error = ${message}, erp_attempts = ${attempt},
      erp_next_retry_at = ${next ? next.toISOString() : null}::timestamptz, erp_attempt_hash = ${retryable ? null : hash} where id = ${ticketId}`);
    await log(db, { ticketId, customerId, direction: 'hdp_to_erp', operation, status: 'failed', sourceDoc: wo, destDoc: mvName, message: retryable ? `${message} — will retry in ${wait} min` : message, attempt, nextRetryAt: next });
    return 'failed' as const;
  };
  const skip = async (message: string) => {
    await db.execute(sql`update tickets set erp_sync_status = 'skipped', erp_sync_error = ${message}, erp_attempt_hash = ${hash}, erp_next_retry_at = null where id = ${ticketId}`);
    await log(db, { ticketId, customerId, direction: 'hdp_to_erp', operation: 'skip', status: 'skipped', sourceDoc: wo, destDoc: mvName, message });
    return 'skipped' as const;
  };

  // Validation before anything is written
  if (!p.std.customer) return skip('The customer has no ERPNext Customer ID. Sync customers from ERPNext (customers are never created from HelpDesk Pro).');
  if (!s.company) return fail(new ErpnextWriteError('Set the ERPNext company in Settings → ERPNext Work Order Sync.', false), mvName ? 'update' : 'create');
  const salesPerson = (await people.forEmployee(p.purpose.employee)) || s.salesPerson;
  if (!salesPerson) return fail(new ErpnextWriteError('Set the default Sales Person in Settings → ERPNext Work Order Sync (Maintenance Visit needs one).', false), mvName ? 'update' : 'create');
  const purposeRow = { service_person: salesPerson, work_done: p.purpose.work_done, description: p.purpose.description };
  const stamp = erpnextDateTime(new Date(), deps.tz);

  try {
    let operation: 'created' | 'linked' | 'updated' = 'updated';
    let doc: Row | null = null;
    if (!mvName) {
      // Duplicate guard: a visit that already carries this work order number is linked, not made again
      const found: Row[] = [];
      for await (const d of client.list(MV, ['name', 'docstatus', 'modified'], [['custom_hdp_work_order', '=', wo]])) found.push(d);
      if (found.length > 1) {
        const names = found.map((d) => str(d.name)).join(', ');
        await db.execute(sql`update tickets set erp_sync_status = 'conflict', erp_sync_error = ${`Several ERPNext visits carry ${wo}: ${names}. Keep one (cancel or delete the others in ERPNext), then retry.`}, erp_attempt_hash = ${hash} where id = ${ticketId}`);
        await log(db, { ticketId, customerId, direction: 'hdp_to_erp', operation: 'conflict', status: 'conflict', sourceDoc: wo, destDoc: names, message: `Several ERPNext visits carry ${wo}: ${names}. Nothing was changed.` });
        return 'conflicts';
      }
      if (found.length === 1) {
        mvName = str(found[0]!.name);
        await db.execute(sql`update tickets set erp_mv_name = ${mvName} where id = ${ticketId}`);
        await log(db, { ticketId, customerId, direction: 'hdp_to_erp', operation: 'link', status: 'success', sourceDoc: wo, destDoc: mvName, message: `Linked to the existing ERPNext visit ${mvName} (no duplicate made).` });
        operation = 'linked';
      } else {
        const created = await client.insert(MV, { ...p.std, ...p.custom, custom_hdp_synced_on: stamp, purposes: [purposeRow] });
        mvName = str(created.name);
        if (!mvName) throw new ErpnextWriteError('ERPNext did not return the new visit number.', true);
        // Save the link at once: a crash after this still never makes a second visit
        await db.execute(sql`update tickets set erp_mv_name = ${mvName}, erp_docstatus = 0 where id = ${ticketId}`);
        await log(db, { ticketId, customerId, direction: 'hdp_to_erp', operation: 'create', status: 'success', sourceDoc: wo, destDoc: mvName, message: `Created ERPNext Maintenance Visit ${mvName}.`, sent: { ...p.std, ...p.custom } });
        doc = { ...p.std, ...p.custom, docstatus: 0, purposes: [purposeRow], name: mvName };
        operation = 'created';
      }
    }

    if (!doc || operation !== 'created') {
      try {
        doc = await client.getDoc(MV, mvName);
      } catch (err) {
        if (/HTTP 404/.test(String((err as Error).message))) {
          return fail(new ErpnextWriteError(`The ERPNext visit ${mvName} no longer exists (deleted in ERPNext). Use "Re-create" to make a new one.`, false), 'update');
        }
        throw err;
      }
      const docstatus = Number(doc.docstatus ?? 0);
      if (docstatus === 2) return fail(new ErpnextWriteError(`The ERPNext visit ${mvName} was cancelled in ERPNext, so it can't be updated. Amend it in ERPNext or use "Re-create".`, false), 'update');

      // Conflict check: fields we own that someone changed in ERPNext since our last write
      const pushed = (r.erp_pushed as Row | null) ?? null;
      const send: Row = docstatus === 0 ? { ...p.std, ...p.custom } : { ...p.custom };
      const previous: Row = {};
      if (pushed) {
        for (const [k, v] of Object.entries(send)) {
          // ERPNext fills some standard fields itself (contact, address…): only our fields and the status are compared
          if (!(k in pushed) || !(k.startsWith('custom_hdp_') || k === 'completion_status' || k === 'mntc_date')) continue;
          const erpNow = norm(doc[k]);
          if (erpNow !== norm(pushed[k]) && erpNow !== norm(v)) previous[k] = doc[k] ?? '';
        }
      }
      const fields: Row = { ...send, custom_hdp_synced_on: stamp };
      if (docstatus === 0) {
        const rows = Array.isArray(doc.purposes) ? (doc.purposes as Row[]) : [];
        fields.purposes = rows.length ? [{ ...rows[0], ...purposeRow }, ...rows.slice(1)] : [purposeRow];
      }
      await client.update(MV, mvName, fields);
      if (Object.keys(previous).length) {
        await log(db, {
          ticketId, customerId, direction: 'hdp_to_erp', operation: 'conflict', status: 'conflict', sourceDoc: wo, destDoc: mvName,
          message: `Changed in ERPNext since the last sync: ${Object.keys(previous).join(', ')}. HelpDesk Pro owns these fields, so its values were applied; the ERPNext values are kept here. Check and mark reviewed.`,
          sent: Object.fromEntries(Object.keys(previous).map((k) => [k, send[k]])), previous,
        });
      }
      doc = { ...doc, ...fields };
    }

    // Resolved / Closed: submit the Draft visit
    let docstatus = Number(doc.docstatus ?? 0);
    let submitNote = '';
    if (p.submit && docstatus === 0) {
      try {
        await client.update(MV, mvName, { docstatus: 1 });
        docstatus = 1;
      } catch (err) {
        if (err instanceof ErpnextWriteError && err.retryable) throw err;
        submitNote = `Updated, but ERPNext refused to submit the visit: ${(err as Error).message}`;
      }
    }

    const pushedNow = { ...(docstatus === 0 || operation === 'created' ? p.std : (r.erp_pushed as Row | null) ?? {}), ...p.custom };
    if (submitNote) {
      await db.execute(sql`update tickets set erp_sync_status = 'failed', erp_sync_error = ${submitNote}, erp_attempts = ${attempt}, erp_next_retry_at = null,
        erp_attempt_hash = ${hash}, erp_pushed = ${JSON.stringify(pushedNow)}::jsonb, erp_docstatus = ${docstatus} where id = ${ticketId}`);
      await log(db, { ticketId, customerId, direction: 'hdp_to_erp', operation: 'submit', status: 'failed', sourceDoc: wo, destDoc: mvName, message: submitNote, attempt });
      return 'failed';
    }
    await db.execute(sql`update tickets set erp_sync_status = 'synced', erp_synced_at = now(), erp_sync_error = '', erp_attempts = 0, erp_next_retry_at = null,
      erp_payload_hash = ${hash}, erp_attempt_hash = null, erp_pushed = ${JSON.stringify(pushedNow)}::jsonb, erp_docstatus = ${docstatus} where id = ${ticketId}`);
    if (operation === 'updated') {
      await log(db, { ticketId, customerId, direction: 'hdp_to_erp', operation: 'update', status: 'success', sourceDoc: wo, destDoc: mvName, message: `Updated ${mvName}${docstatus === 1 && p.submit ? ' (submitted)' : ''}.`, sent: p.custom });
    } else if (p.submit && docstatus === 1) {
      await log(db, { ticketId, customerId, direction: 'hdp_to_erp', operation: 'submit', status: 'success', sourceDoc: wo, destDoc: mvName, message: `Submitted ${mvName}.` });
    }
    return operation;
  } catch (err) {
    return fail(err, mvName ? 'update' : 'create');
  }
}

// ---------------------------------------------------------------- one work order: status, retry, re-create

export async function ticketSyncInfo(db: Db, ticketId: number, erpUrl: string) {
  const r = await db.execute(sql`select t.erp_mv_name, t.erp_sync_status, t.erp_synced_at, t.erp_sync_error, t.erp_next_retry_at, t.erp_source, t.erp_include, t.created_at, t.erp_docstatus
    from tickets t where t.id = ${ticketId}`);
  const t = r.rows[0] as Row | undefined;
  if (!t) return null;
  const s = await getWoSettings(db);
  const eligible = t.erp_source === 'helpdesk' && (!!t.erp_mv_name || !!t.erp_include || (!!s.syncFrom && new Date(t.created_at as string) >= new Date(s.syncFrom)));
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return {
    enabled: s.enabled,
    eligible,
    mvName: (t.erp_mv_name as string | null) ?? null,
    url: t.erp_mv_name && erpUrl ? `${erpUrl}/app/maintenance-visit/${encodeURIComponent(String(t.erp_mv_name))}` : null,
    status: eligible ? ((t.erp_sync_status as string | null) ?? 'pending') : 'not-synced',
    syncedAt: iso(t.erp_synced_at),
    nextRetryAt: iso(t.erp_next_retry_at),
    error: eligible ? str(t.erp_sync_error) : '',
    submitted: t.erp_docstatus === 1,
    source: str(t.erp_source),
  };
}

/** Retry one work order now. recreate: the linked visit was deleted/cancelled in ERPNext — make a new one. */
export async function retryTicket(deps: WoDeps, ticketId: number, recreate = false) {
  const { db } = deps;
  if (recreate) {
    const r = await db.execute(sql`select erp_mv_name from tickets where id = ${ticketId}`);
    const old = (r.rows[0] as Row | undefined)?.erp_mv_name as string | null;
    await db.execute(sql`update tickets set erp_mv_name = null, erp_pushed = null, erp_docstatus = null where id = ${ticketId}`);
    await log(db, { ticketId, direction: 'hdp_to_erp', operation: 'link', status: 'success', sourceDoc: '', destDoc: old ?? '', message: `Link to ${old ?? '—'} removed for re-create.` });
  }
  await db.execute(sql`update tickets set erp_sync_status = case when erp_sync_status is null then null else 'pending' end, erp_next_retry_at = null where id = ${ticketId}`);
  return runWoSync(deps, { ticketId, force: true });
}

/** Retry every failed work order now (e.g. after fixing a setting). */
export async function retryFailed(deps: WoDeps) {
  await deps.db.execute(sql`update tickets set erp_sync_status = 'pending', erp_next_retry_at = null, erp_attempt_hash = null where erp_sync_status in ('failed', 'skipped')`);
  return runWoSync(deps);
}

// ---------------------------------------------------------------- Prepare ERPNext

export async function prepareInfo(deps: WoDeps) {
  const client = new ErpnextClient(deps.erp, deps.fetchFn, deps.sleep);
  if (!client.isConfigured()) throw new HttpError(400, 'ERPNext is not configured. Add ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET to .env.');
  const have = new Set<string>();
  try {
    for await (const f of client.list('Custom Field', ['fieldname'], [['dt', '=', MV], ['fieldname', 'like', 'custom_hdp_%']])) have.add(str(f.fieldname));
  } catch (err) {
    throw new HttpError(502, `Could not read Custom Fields in ERPNext: ${(err as Error).message}. The API user needs the System Manager role to prepare ERPNext.`);
  }
  let canReadVisits = true;
  let visitMessage = '';
  try {
    for await (const _ of client.list(MV, ['name'], [])) break;
  } catch (err) {
    canReadVisits = false;
    visitMessage = (err as Error).message;
  }
  const companies: string[] = [];
  const salesPersons: { name: string; employee: string }[] = [];
  try {
    for await (const c of client.list('Company', ['name'], [])) companies.push(str(c.name));
  } catch {
    /* listed as empty */
  }
  try {
    for await (const sp of client.list('Sales Person', ['name', 'employee', 'is_group'], [['is_group', '=', 0]])) salesPersons.push({ name: str(sp.name), employee: str(sp.employee) });
  } catch {
    /* listed as empty */
  }
  // Connection: which ERPNext user the keys belong to, and read access to each DocType the sync uses
  let apiUser = '';
  try {
    apiUser = str(await client.method('frappe.auth.get_logged_user', {}));
  } catch {
    /* shown as unknown */
  }
  const NEED: [string, string][] = [
    ['Maintenance Visit', 'create, update and submit the visits'],
    ['Customer', 'link the visit to the customer'],
    ['Contact', 'contact person on the visit'],
    ['Address', 'site address on the visit'],
    ['Project', 'project on the visit'],
    ['Company', 'company on the visit'],
    ['Sales Person', 'engineer on the visit (Purposes row)'],
    ['Custom Field', 'Prepare ERPNext (System Manager)'],
  ];
  const checks: { doctype: string; need: string; ok: boolean; message: string }[] = [];
  for (const [doctype, need] of NEED) {
    if (doctype === 'Custom Field') {
      checks.push({ doctype, need, ok: true, message: 'readable' });
      continue;
    }
    try {
      for await (const _ of client.list(doctype, ['name'], [])) break;
      checks.push({ doctype, need, ok: true, message: 'readable' });
    } catch (err) {
      checks.push({ doctype, need, ok: false, message: (err as Error).message.slice(0, 200) });
    }
  }
  return {
    connection: { url: deps.erp.url, apiUser: apiUser || 'unknown', checkedAt: new Date().toISOString() },
    checks,
    fields: CUSTOM_FIELDS.map((f) => ({ fieldname: f.fieldname, label: f.label || f.fieldtype, fieldtype: f.fieldtype, exists: have.has(f.fieldname) })),
    missing: CUSTOM_FIELDS.filter((f) => !have.has(f.fieldname)).length,
    canReadVisits,
    visitMessage,
    companies,
    salesPersons,
  };
}

/** Add the missing custom fields to Maintenance Visit (each Allow on Submit). Fields that exist are left alone. */
export async function prepareErpnext(deps: WoDeps, userId: number) {
  const client = new ErpnextClient(deps.erp, deps.fetchFn, deps.sleep);
  const info = await prepareInfo(deps);
  const have = new Set(info.fields.filter((f) => f.exists).map((f) => f.fieldname));
  const created: string[] = [];
  let after = 'maintenance_schedule_detail';
  for (const f of CUSTOM_FIELDS) {
    if (!have.has(f.fieldname)) {
      const body: Row = { dt: MV, ...f, insert_after: after };
      if (!BREAKS.has(f.fieldtype)) body.allow_on_submit = 1;
      if (!f.label) delete body.label;
      try {
        await client.insert('Custom Field', body);
      } catch (err) {
        await log(deps.db, { direction: 'hdp_to_erp', operation: 'prepare', status: 'failed', message: `Custom field ${f.fieldname}: ${(err as Error).message}`, attempt: 1 });
        throw new HttpError(502, `ERPNext refused the field ${f.fieldname}: ${(err as Error).message}`);
      }
      created.push(f.fieldname);
    }
    after = f.fieldname;
  }
  const s = await getWoSettings(deps.db);
  await writeJson(deps.db, 'erp_wo_sync', { ...s, fieldsReadyAt: new Date().toISOString() });
  await log(deps.db, { direction: 'hdp_to_erp', operation: 'prepare', status: 'success', message: created.length ? `Added ${created.length} fields to Maintenance Visit.` : 'All HelpDesk fields were already in ERPNext.', reviewedBy: userId });
  return { created, ...(await prepareInfo(deps)) };
}

// ---------------------------------------------------------------- initial sync (history)

function historySql(s: WoSettings, from?: string): SQL {
  const before = s.syncFrom ? sql`and t.created_at < ${s.syncFrom}::timestamptz` : sql``;
  const since = from ? sql`and t.created_at >= ${from}::date` : sql``;
  return sql`t.erp_source = 'helpdesk' and t.erp_mv_name is null and not t.erp_include ${before} ${since}`;
}

type PlanRow = {
  ticketId: number;
  workOrder: string;
  created: string;
  status: string;
  customer: string;
  customerErpId: string;
  action: 'create' | 'link' | 'skip' | 'blocked';
  group: 'create' | 'link' | 'missing-customer' | 'invalid-mapping' | 'duplicate' | 'validation-error';
  visit: string;
  note: string;
};

/**
 * What the initial sync would do — nothing is written anywhere. Reads ERPNext Customers and
 * Maintenance Visits once, and classifies every older work order:
 *   create · link (a visit already carries its number) · missing customer (no ERPNext ID) ·
 *   invalid mapping (customer not in ERPNext, visit of another customer) · duplicate (2+ visits) ·
 *   validation error (what Maintenance Visit would refuse: no company / Sales Person).
 * Warnings that do not stop the sync (project or contact not sent) are listed per row.
 */
export async function initialPlan(deps: WoDeps, from?: string) {
  const { db } = deps;
  const s = await getWoSettings(db);
  const r = await db.execute(sql`
    select t.id, t.ticket_no, t.status, t.created_at, c.customer_name, c.erpnext_id, t.project_id, p.name as project_ok,
      ct.customer_id as contact_customer, ct.erpnext_id as contact_erp, t.customer_id,
      (select e.erpnext_employee_id from service_calls sc join call_engineers ce on ce.call_id = sc.id join engineers e on e.id = ce.engineer_id
         where sc.ticket_id = t.id and sc.status <> 'Cancelled' and ce.is_lead order by sc.scheduled_date desc nulls last, sc.id desc limit 1) as lead_employee
    from tickets t join customers c on c.id = t.customer_id
      left join erp_projects p on p.name = t.project_id
      left join contacts ct on ct.id = t.contact_id
    where ${historySql(s, from)} order by t.id`);
  const rows = r.rows as Row[];
  const totals = (await db.execute(sql`select count(*) filter (where erp_source = 'helpdesk')::int as all_wo,
      count(*) filter (where erp_mv_name is not null)::int as linked,
      count(*) filter (where erp_sync_status = 'synced')::int as synced from tickets`)).rows[0] as Row;

  const client = new ErpnextClient(deps.erp, deps.fetchFn, deps.sleep);
  const erpErrors: string[] = [];
  // ERPNext Customers (to find IDs that no longer exist there)
  let customers: Map<string, boolean> | null = null;
  // ERPNext Maintenance Visits by work order number
  const byWo = new Map<string, { name: string; customer: string }[]>();
  let erpVisits: number | null = null;
  let erpWithoutWo = 0;
  let fieldsMissing = false;
  if (!client.isConfigured()) erpErrors.push('ERPNext is not configured.');
  else {
    try {
      customers = new Map();
      for await (const c of client.list('Customer', ['name', 'disabled'], [])) customers.set(str(c.name), Number(c.disabled ?? 0) === 1);
    } catch (err) {
      customers = null;
      erpErrors.push(`Customers: ${(err as Error).message}`);
    }
    try {
      erpVisits = 0;
      for await (const d of client.list(MV, ['name', 'customer', 'custom_hdp_work_order'], [])) {
        erpVisits++;
        const wo = str(d.custom_hdp_work_order);
        if (!wo) erpWithoutWo++;
        else byWo.set(wo, [...(byWo.get(wo) ?? []), { name: str(d.name), customer: str(d.customer) }]);
      }
    } catch (err) {
      // Before Prepare ERPNext the custom field does not exist: count the visits without it
      fieldsMissing = /custom_hdp_work_order|Unknown column|not permitted|417|DataError/i.test((err as Error).message);
      erpVisits = 0;
      try {
        for await (const _ of client.list(MV, ['name'], [])) erpVisits++;
        erpWithoutWo = erpVisits;
      } catch (err2) {
        erpVisits = null;
        erpErrors.push(`Maintenance Visits: ${(err2 as Error).message}`);
      }
    }
  }
  const people = new SalesPeople(client);
  const settingsProblem = !s.company ? 'No ERPNext company chosen in Setup.' : '';

  const plan: PlanRow[] = [];
  const byStatus: Record<string, number> = {};
  const hdpNumbers = new Set<string>();
  for (const t of rows) {
    const wo = str(t.ticket_no);
    hdpNumbers.add(wo);
    byStatus[str(t.status)] = (byStatus[str(t.status)] ?? 0) + 1;
    const cust = str(t.erpnext_id);
    const found = byWo.get(wo) ?? [];
    const warn: string[] = [];
    if (t.project_id && !t.project_ok) warn.push(`project ${str(t.project_id)} is not in ERPNext (sent blank)`);
    if (t.contact_customer && Number(t.contact_customer) !== Number(t.customer_id)) warn.push('contact belongs to another customer (not sent)');
    else if (t.contact_customer && !t.contact_erp) warn.push('contact is not from ERPNext (name/mobile sent as text)');
    const base = { ticketId: Number(t.id), workOrder: wo, created: new Date(t.created_at as string).toISOString(), status: str(t.status), customer: str(t.customer_name), customerErpId: cust };
    const add = (action: PlanRow['action'], group: PlanRow['group'], visit: string, note: string) => plan.push({ ...base, action, group, visit, note: [note, ...warn].filter(Boolean).join('; ') });
    if (!cust) add('skip', 'missing-customer', '', 'Customer has no ERPNext ID');
    else if (customers && !customers.has(cust)) add('blocked', 'invalid-mapping', '', `ERPNext has no Customer "${cust}" (renamed or deleted?)`);
    else if (found.length > 1) add('blocked', 'duplicate', found.map((f) => f.name).join(', '), `${found.length} ERPNext visits carry this number`);
    else if (found.length === 1 && found[0]!.customer && found[0]!.customer !== cust) add('blocked', 'invalid-mapping', found[0]!.name, `Visit ${found[0]!.name} is for customer ${found[0]!.customer}, the work order for ${cust}`);
    else if (settingsProblem) add('blocked', 'validation-error', found[0]?.name ?? '', settingsProblem);
    else if (!((await people.forEmployee(str(t.lead_employee))) || s.salesPerson)) add('blocked', 'validation-error', found[0]?.name ?? '', 'No Sales Person: the engineer has none in ERPNext and no default is set');
    else if (customers?.get(cust)) add(found.length ? 'link' : 'create', found.length ? 'link' : 'create', found[0]?.name ?? '', 'Note: the ERPNext Customer is disabled');
    else if (found.length === 1) add('link', 'link', found[0]!.name, 'Visit already carries this work order number');
    else add('create', 'create', '', '');
  }
  // ERPNext visits pointing to a work order number HelpDesk Pro does not have (in scope or synced)
  const known = new Set((await db.execute(sql`select ticket_no from tickets`)).rows.map((x) => str((x as Row).ticket_no)));
  const orphans = [...byWo.entries()].filter(([wo]) => !known.has(wo)).map(([wo, v]) => ({ workOrder: wo, visits: v.map((x) => x.name) }));
  const dupInErp = [...byWo.entries()].filter(([, v]) => v.length > 1).map(([wo, v]) => ({ workOrder: wo, visits: v.map((x) => x.name) }));
  const count = (g: PlanRow['group']) => plan.filter((p) => p.group === g).length;
  const sample = (g: PlanRow['group']) => plan.filter((p) => p.group === g).slice(0, 20);
  const dates = rows.map((t) => new Date(t.created_at as string).getTime());
  return {
    settings: { company: s.company, salesPerson: s.salesPerson, syncFrom: s.syncFrom, fieldsReady: !!s.fieldsReadyAt },
    scope: { from: from ?? null, oldest: dates.length ? new Date(Math.min(...dates)).toISOString() : null, newest: dates.length ? new Date(Math.max(...dates)).toISOString() : null, byStatus },
    metrics: {
      totalWorkOrders: Number(totals.all_wo),
      alreadyLinked: Number(totals.linked),
      inScope: rows.length,
      existingErpRecords: erpVisits,
      matching: count('link') + Number(totals.linked),
      toCreate: count('create'),
      toUpdate: count('link'),
      unmatchedErp: erpWithoutWo + orphans.length,
      duplicateCandidates: count('duplicate') + dupInErp.filter((d) => !hdpNumbers.has(d.workOrder)).length,
      missingCustomers: count('missing-customer'),
      invalidMappings: count('invalid-mapping'),
      validationErrors: count('validation-error'),
      withWarnings: plan.filter((p) => p.note.includes('(sent blank)') || p.note.includes('(not sent)') || p.note.includes('as text')).length,
    },
    samples: { create: sample('create'), link: sample('link'), duplicate: sample('duplicate'), missingCustomer: sample('missing-customer'), invalidMapping: sample('invalid-mapping'), validationError: sample('validation-error') },
    erpnext: { visitsWithoutWorkOrder: erpWithoutWo, orphans: orphans.slice(0, 50), duplicates: dupInErp.slice(0, 50), fieldsMissing, errors: erpErrors },
    plan,
  };
}

/** Preview for the screen (the full row list goes to the CSV). */
export async function initialPreview(deps: WoDeps, from?: string) {
  const { plan: _plan, ...rest } = await initialPlan(deps, from);
  return rest;
}

/** The whole preview as CSV: one row per older work order, with the planned action and why. */
export async function initialPreviewCsv(deps: WoDeps, from?: string) {
  const p = await initialPlan(deps, from);
  const q = (v: unknown) => {
    const t = str(v).replace(/^([=+\-@])/, "'$1"); // no spreadsheet formulas
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const m = p.metrics;
  const head = [
    ['HelpDesk Pro → ERPNext initial sync preview', new Date().toISOString()],
    ['Total HelpDesk Pro work orders', m.totalWorkOrders],
    ['Already linked to an ERPNext visit', m.alreadyLinked],
    ['Older work orders in this preview', m.inScope],
    ['Existing ERPNext Maintenance Visits', m.existingErpRecords ?? 'not read'],
    ['Matching records', m.matching],
    ['Records to create', m.toCreate],
    ['Records to update (link)', m.toUpdate],
    ['Unmatched ERPNext visits', m.unmatchedErp],
    ['Duplicate candidates', m.duplicateCandidates],
    ['Missing customers', m.missingCustomers],
    ['Invalid mappings', m.invalidMappings],
    ['Validation errors', m.validationErrors],
    ['Rows with warnings', m.withWarnings],
    [],
    ['Work order', 'Created', 'Status', 'Customer', 'ERPNext customer ID', 'Planned action', 'Group', 'ERPNext visit', 'Notes'],
  ];
  const body = p.plan.map((r) => [r.workOrder, r.created.slice(0, 10), r.status, r.customer, r.customerErpId, r.action, r.group, r.visit, r.note]);
  return [...head, ...body].map((row) => row.map(q).join(',')).join('\r\n') + '\r\n';
}

/** Approve the old work orders for sending; the worker then sends them in batches. */
export async function initialConfirm(deps: WoDeps, userId: number, from?: string) {
  const { db } = deps;
  const s = await getWoSettings(db);
  if (!s.enabled) throw new HttpError(400, 'Switch the sync on first.');
  const r = await db.execute(sql`update tickets t set erp_include = true, erp_sync_status = 'pending' where ${historySql(s, from)} returning t.id`);
  const n = r.rows.length;
  await log(db, { direction: 'hdp_to_erp', operation: 'initial', status: 'success', message: `Initial sync approved: ${n} older work orders${from ? ` from ${from}` : ''} will be sent to ERPNext (existing visits are linked, never duplicated).`, reviewedBy: userId });
  return { approved: n };
}

// ---------------------------------------------------------------- health + log

export async function woHealth(db: Db) {
  const s = await getWoSettings(db);
  const st = await getWoState(db);
  const c = await db.execute(sql`select
      count(*) filter (where t.erp_sync_status = 'synced')::int as synced,
      count(*) filter (where (${eligibleSql(s)}) and (t.erp_sync_status is null or t.erp_sync_status = 'pending'))::int as pending,
      count(*) filter (where t.erp_sync_status = 'failed')::int as failed,
      count(*) filter (where t.erp_sync_status = 'skipped')::int as skipped,
      count(*) filter (where t.erp_sync_status = 'conflict')::int as blocked,
      count(*) filter (where t.erp_mv_name is not null)::int as linked
    from tickets t`);
  const l = await db.execute(sql`select
      count(*) filter (where operation = 'create' and status = 'success')::int as created,
      count(*) filter (where operation = 'update' and status = 'success')::int as updated,
      count(*) filter (where operation = 'link' and status = 'success' and source_doc <> '')::int as duplicates_prevented,
      count(*) filter (where status = 'conflict' and reviewed_at is null)::int as conflicts_open
    from erp_wo_sync_log where direction = 'hdp_to_erp'`);
  return { settings: s, state: st, counts: { ...(c.rows[0] as Row), ...(l.rows[0] as Row) }, fieldMap: FIELD_MAP };
}

export async function woLog(db: Db, q: Record<string, unknown>) {
  const page = Math.max(1, Number(q.page) || 1);
  const size = 30;
  const conds: SQL[] = [];
  if (typeof q.status === 'string' && q.status) conds.push(q.status === 'open-conflict' ? sql`l.status = 'conflict' and l.reviewed_at is null` : sql`l.status = ${q.status}`);
  if (typeof q.direction === 'string' && q.direction) conds.push(sql`l.direction = ${q.direction}`);
  if (q.customerId && Number(q.customerId)) conds.push(sql`l.customer_id = ${Number(q.customerId)}`);
  if (typeof q.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.from)) conds.push(sql`l.created_at >= ${q.from}::date`);
  if (typeof q.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(q.to)) conds.push(sql`l.created_at < ${q.to}::date + 1`);
  if (typeof q.q === 'string' && q.q.trim()) conds.push(sql`(l.source_doc ilike ${`%${q.q.trim()}%`} or l.dest_doc ilike ${`%${q.q.trim()}%`})`);
  const where = conds.length ? sql`where ${sql.join(conds, sql` and `)}` : sql``;
  const total = Number(((await db.execute(sql`select count(*)::int as n from erp_wo_sync_log l ${where}`)).rows[0] as Row).n);
  const rows = await db.execute(sql`select l.*, c.customer_name, t.status as wo_status, t.erp_sync_status as wo_sync
    from erp_wo_sync_log l left join customers c on c.id = l.customer_id left join tickets t on t.id = l.ticket_id
    ${where} order by l.id desc limit ${size} offset ${(page - 1) * size}`);
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return {
    total,
    page,
    pageSize: size,
    items: (rows.rows as Row[]).map((r) => ({
      id: Number(r.id),
      ticketId: r.ticket_id === null ? null : Number(r.ticket_id),
      customerId: r.customer_id === null ? null : Number(r.customer_id),
      customerName: r.customer_name ?? null,
      direction: r.direction,
      operation: r.operation,
      status: r.status,
      sourceDoc: r.source_doc,
      destDoc: r.dest_doc,
      message: r.message,
      attempt: r.attempt,
      nextRetryAt: iso(r.next_retry_at),
      sent: r.sent ?? null,
      previous: r.previous ?? null,
      reviewedAt: iso(r.reviewed_at),
      createdAt: iso(r.created_at),
      woSync: r.wo_sync ?? null,
    })),
  };
}

export async function reviewConflict(db: Db, id: number, userId: number) {
  const r = await db.update(erpWoSyncLog).set({ reviewedAt: new Date(), reviewedBy: userId }).where(and(eq(erpWoSyncLog.id, id), eq(erpWoSyncLog.status, 'conflict'))).returning({ id: erpWoSyncLog.id });
  if (!r.length) throw new HttpError(404, 'No such conflict.');
  return { ok: true };
}

// ---------------------------------------------------------------- background trigger

let kickFn: (() => void) | null = null;
/** server.ts installs the debounced runner; tests leave it unset (they run passes themselves). */
export function setWoSyncKick(fn: (() => void) | null) {
  kickFn = fn;
}
/** Called after any change to work orders, visits, reports or feedback. */
export function kickWoSync() {
  kickFn?.();
}
