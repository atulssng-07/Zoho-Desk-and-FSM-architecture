/**
 * ERPNext Projects in HelpDesk Pro: search (Work Order form), the project on a work order,
 * the Projects list and its sync. ERPNext stays the master; erp_projects is a read-only copy
 * matched on the ERPNext Project ID, so a project is never duplicated.
 */
import { eq, inArray, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import type { Config } from '../config.js';
import { appSettings, customers, erpProjects } from '../db/schema.js';
import { can, type Access } from '../auth/permissions.js';
import { ErpnextClient, type FetchFn } from '../erpnext/client.js';
import { latestSyncLog, syncProjects, upsertProject } from '../erpnext/sync.js';
import { scopeFor } from '../dashboards/common.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';

export type PCtx = { userId: number; access: Access; timezone: string };
const may = (a: Access, action: 'read' | 'sync' | 'write' | 'report' | 'export') => a.isAdmin || can(a, 'Project', action);
export function guardProject(a: Access, action: 'read' | 'sync' | 'write' | 'report' | 'export') {
  if (!may(a, action)) {
    const label = { read: 'Read', sync: 'Sync from ERPNext', write: 'Write (change project)', report: 'Report (Project Dashboard)', export: 'Export' }[action];
    throw new HttpError(403, `Not permitted: ${label} on Project. Ask an Admin to change it in Role Permissions.`);
  }
}

export async function projectSettings(db: Db) {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, ['project_required', 'project_allow_mismatch']));
  const v = (k: string) => rows.find((r) => r.key === k)?.value;
  return { required: v('project_required') === 'true', allowMismatch: (v('project_allow_mismatch') ?? 'true') === 'true' };
}
export async function saveProjectSettings(db: Db, raw: unknown, ctx: { access: Access }) {
  if (!ctx.access.isAdmin) throw new HttpError(403, 'Only an Admin can change these settings.');
  const b = (raw ?? {}) as { required?: unknown; allowMismatch?: unknown };
  if (typeof b.required !== 'boolean' || typeof b.allowMismatch !== 'boolean') throw invalid({ form: 'Tick or untick each setting.' });
  for (const [key, value] of [['project_required', String(b.required)], ['project_allow_mismatch', String(b.allowMismatch)]] as const) {
    await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  }
  return projectSettings(db);
}

const PUBLIC = sql`p.id, p.name, p.project_name as "projectName", p.status, p.customer_id::int as "customerId", p.customer_erpnext_id as "customerErpnextId",
  c.customer_name as "customerName", p.expected_start::text as "expectedStart", p.expected_end::text as "expectedEnd", p.percent_complete as "percentComplete",
  p.project_type as "projectType", p.priority, p.company, p.department, p.sales_order as "salesOrder", p.is_active as "isActive"`;
type ProjectRow = { id: number; name: string; projectName: string; status: string; customerId: number | null; customerErpnextId: string; customerName: string | null; expectedStart: string | null; expectedEnd: string | null };

/**
 * Work Order form: the customer's projects first (reliable link: ERPNext Project.customer), or all
 * projects when asked. A project ID typed exactly that is not here yet is read from ERPNext once.
 */
export async function searchProjects(db: Db, q: Record<string, unknown>, ctx: PCtx, erp?: { config: Config; fetchFn?: FetchFn }) {
  guardProject(ctx.access, 'read');
  const text = typeof q.q === 'string' ? q.q.trim().slice(0, 100) : '';
  const customerId = typeof q.customerId === 'string' && /^\d+$/.test(q.customerId) ? Number(q.customerId) : null;
  const all = q.all === '1' || !customerId;
  const like = `%${text.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
  const where: SQL[] = [sql`true`];
  if (!all && customerId) where.push(sql`p.customer_id = ${customerId}`);
  if (text) where.push(sql`(p.project_name ilike ${like} or p.name ilike ${like} or c.customer_name ilike ${like} or p.customer_erpnext_id ilike ${like})`);
  const run = async () =>
    (await db.execute(sql`
      select ${PUBLIC} from erp_projects p left join customers c on c.id = p.customer_id
      where ${sql.join(where, sql` and `)}
      order by (p.status = 'Open') desc, ${customerId ? sql`(p.customer_id = ${customerId}) desc,` : sql``} p.erp_modified_at desc nulls last, p.project_name
      limit 25`)).rows as ProjectRow[];
  let rows = await run();
  let fetched = false;
  if (!rows.length && text && /^[\w .\-/]{3,140}$/.test(text) && erp) {
    // Typed an exact ERPNext Project ID that was created after the last sync
    const client = new ErpnextClient(erp.config.erpnext, erp.fetchFn);
    if (client.isConfigured()) {
      try {
        const doc = await client.getDoc('Project', text);
        if ((await upsertProject(db, doc)) !== 'skipped') {
          rows = await run();
          fetched = true;
        }
      } catch {
        /* not in ERPNext either, or ERPNext is unreachable: the stored list is still used */
      }
    }
  }
  const count = customerId ? Number((await db.execute(sql`select count(*)::int as n from erp_projects where customer_id = ${customerId}`)).rows[0]?.n ?? 0) : null;
  return { items: rows, customerProjects: count, fetchedFromErpnext: fetched };
}

/**
 * Check the project chosen on a work order. A project of another customer needs the setting that allows it,
 * Write on Project, and a reason; a project with no customer in ERPNext is accepted as it is.
 * `raw === undefined` (field not sent) keeps the work order's current project.
 */
export async function checkProject(
  db: Db,
  raw: string | null | undefined,
  reasonRaw: string,
  customer: { id: number; erpnextId: string; customerName: string },
  current: { projectId: string | null; projectMismatchReason: string } | null,
  access: Access | undefined,
) {
  const f: Record<string, string> = {};
  if (raw === undefined && current) return { f, projectId: current.projectId ?? null, mismatchReason: current.projectMismatchReason ?? '', changed: false, note: '' };
  const projectId = (raw ?? '').trim() || null;
  const changed = projectId !== (current?.projectId ?? null);
  const settings = await projectSettings(db);
  if (!projectId) {
    if (settings.required) f.projectId = 'Choose the project (required by Settings).';
    if (changed && current && access && !may(access, 'write')) f.projectId = 'Not permitted: Write on Project (change the project of a work order).';
    return { f, projectId: null, mismatchReason: '', changed, note: changed && current?.projectId ? `Project removed (was ${current.projectId}).` : '' };
  }
  if (!changed) return { f, projectId, mismatchReason: current?.projectMismatchReason ?? '', changed: false, note: '' };
  if (access && !may(access, current ? 'write' : 'read')) {
    f.projectId = current ? 'Not permitted: Write on Project (change the project of a work order).' : 'Not permitted: Read on Project.';
    return { f, projectId, mismatchReason: '', changed, note: '' };
  }
  const [p] = await db.select().from(erpProjects).where(eq(erpProjects.name, projectId)).limit(1);
  if (!p) {
    f.projectId = 'Choose a project from the list (synced from ERPNext).';
    return { f, projectId, mismatchReason: '', changed, note: '' };
  }
  const otherCustomer = !!p.customerErpnextId && p.customerErpnextId !== customer.erpnextId;
  const reason = reasonRaw.trim().slice(0, 500);
  if (otherCustomer) {
    const owner = p.customerId ? ((await db.select({ n: customers.customerName }).from(customers).where(eq(customers.id, p.customerId)).limit(1))[0]?.n ?? p.customerErpnextId) : p.customerErpnextId;
    if (!settings.allowMismatch) f.projectId = `${p.projectName} belongs to ${owner}, not ${customer.customerName}. Choose a project of this customer.`;
    else if (access && !may(access, 'write')) f.projectId = `${p.projectName} belongs to ${owner}. Using another customer's project needs Write on Project.`;
    else if (reason.length < 5) f.projectMismatchReason = `${p.projectName} belongs to ${owner}, not ${customer.customerName}. Write why this work order goes under it.`;
    return { f, projectId, mismatchReason: reason, changed, note: `Project: ${p.name} (${p.projectName}) — belongs to ${owner}; reason: ${reason}` };
  }
  return { f, projectId, mismatchReason: '', changed, note: `Project: ${p.name} (${p.projectName}).` };
}

// ---- Projects list ---------------------------------------------------------------------------

const PAGE = 25;
const SORTS: Record<string, SQL> = {
  activity: sql`last_activity desc nulls last, p.project_name`,
  name: sql`p.project_name asc`,
  workorders: sql`wo_total desc, p.project_name`,
  start: sql`p.expected_start desc nulls last`,
  end: sql`p.expected_end asc nulls last`,
};

export async function listProjects(db: Db, q: Record<string, unknown>, ctx: PCtx) {
  guardProject(ctx.access, 'read');
  const scope = scopeFor({ userId: ctx.userId, access: ctx.access, timezone: ctx.timezone });
  const T = scope.tickets ?? sql`false`;
  const C = scope.calls ?? sql`false`;
  const page = Math.max(1, Math.min(100_000, Number(q.page) || 1));
  const where: SQL[] = [sql`true`];
  const text = typeof q.q === 'string' ? q.q.trim().slice(0, 100) : '';
  if (text) {
    const like = `%${text.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    where.push(sql`(p.project_name ilike ${like} or p.name ilike ${like} or c.customer_name ilike ${like})`);
  }
  if (typeof q.status === 'string' && q.status) where.push(sql`p.status = ${q.status.slice(0, 40)}`);
  if (typeof q.customerId === 'string' && /^\d+$/.test(q.customerId)) where.push(sql`p.customer_id = ${Number(q.customerId)}`);
  if (q.withWork === '1') where.push(sql`exists (select 1 from tickets t where t.project_id = p.name and t.deleted_at is null)`);
  const W = sql.join(where, sql` and `);
  const sort = SORTS[String(q.sort)] ?? SORTS.activity!;
  const rows = (await db.execute(sql`
    select ${PUBLIC},
      coalesce(w.total, 0)::int as wo_total, coalesce(w.done, 0)::int as wo_done, coalesce(w.pending, 0)::int as wo_pending,
      coalesce(v.visits, 0)::int as visits, greatest(w.last, v.last) as last_activity
    from erp_projects p
    left join customers c on c.id = p.customer_id
    left join lateral (
      select count(*) as total, count(*) filter (where t.status in ('Resolved', 'Closed')) as done,
             count(*) filter (where t.status not in ('Resolved', 'Closed', 'Cancelled')) as pending, max(t.updated_at) as last
      from tickets t where t.project_id = p.name and t.deleted_at is null and ${T}) w on true
    left join lateral (
      select count(*) as visits, max(c.updated_at) as last from service_calls c join tickets t on t.id = c.ticket_id
      where t.project_id = p.name and c.deleted_at is null and c.status <> 'Cancelled' and t.deleted_at is null and ${C}) v on true
    where ${W}
    order by ${sort} limit ${PAGE} offset ${(page - 1) * PAGE}`)).rows as Record<string, unknown>[];
  const total = Number((await db.execute(sql`select count(*)::int as n from erp_projects p left join customers c on c.id = p.customer_id where ${W}`)).rows[0]?.n ?? 0);
  const statuses = (await db.execute(sql`select status, count(*)::int as n from erp_projects group by 1 order by 1`)).rows as { status: string; n: number }[];
  const last = await latestSyncLog(db, 'projects');
  return {
    items: rows.map((r) => ({
      id: r.id, name: r.name, projectName: r.projectName, status: r.status, customerId: r.customerId, customerName: r.customerName, customerErpnextId: r.customerErpnextId,
      expectedStart: r.expectedStart, expectedEnd: r.expectedEnd, percentComplete: r.percentComplete === null ? null : Number(r.percentComplete),
      workOrders: Number(r.wo_total), completed: Number(r.wo_done), pending: Number(r.wo_pending), visits: Number(r.visits),
      lastActivity: r.last_activity ? new Date(r.last_activity as string).toISOString() : null,
    })),
    total,
    page,
    pageSize: PAGE,
    statuses,
    sync: last ? { status: last.status, startedAt: last.startedAt, finishedAt: last.finishedAt, created: last.createdCount, updated: last.updatedCount, failed: last.skippedCount, message: last.message, trigger: last.trigger } : null,
    canSync: may(ctx.access, 'sync'),
    canReport: may(ctx.access, 'report'),
    canExport: may(ctx.access, 'export'),
  };
}

/** Sync Projects now (same ERPNext connection and keys as the customer sync). */
export async function syncProjectsNow(db: Db, config: Config, ctx: PCtx, fetchFn?: FetchFn) {
  guardProject(ctx.access, 'sync');
  const client = new ErpnextClient(config.erpnext, fetchFn);
  if (!client.isConfigured()) throw new HttpError(400, 'ERPNext is not configured. Add ERPNEXT_API_KEY and ERPNEXT_API_SECRET to .env.');
  const full = (await db.select({ n: sql<number>`count(*)::int` }).from(erpProjects))[0]!.n === 0;
  const log = await syncProjects(db, client, config.erpnext, full, { trigger: 'manual', by: ctx.userId });
  return { status: log.status, created: log.createdCount, updated: log.updatedCount, failed: log.skippedCount, message: log.message, startedAt: log.startedAt, finishedAt: log.finishedAt };
}

/** The project card on a work order (and on its visits / reports). */
export async function projectCard(db: Db, projectName: string | null, ctx: PCtx) {
  if (!projectName) return null;
  const [p] = (await db.execute(sql`select ${PUBLIC}, p.notes, p.last_synced_at as "lastSyncedAt" from erp_projects p left join customers c on c.id = p.customer_id where p.name = ${projectName}`)).rows as (ProjectRow & { notes: string; lastSyncedAt: string })[];
  if (!p) return { name: projectName, missing: true };
  if (!may(ctx.access, 'read')) return { id: p.id, name: p.name, projectName: p.projectName, limited: true };
  const scope = scopeFor({ userId: ctx.userId, access: ctx.access, timezone: ctx.timezone });
  const T = scope.tickets ?? sql`false`;
  const s = (await db.execute(sql`
    select count(*)::int as total, count(*) filter (where t.status in ('Resolved', 'Closed'))::int as done,
           count(*) filter (where t.status not in ('Resolved', 'Closed', 'Cancelled'))::int as pending,
           (select count(*)::int from service_calls c join tickets t2 on t2.id = c.ticket_id where t2.project_id = ${p.name} and t2.deleted_at is null and c.deleted_at is null and c.status <> 'Cancelled') as visits,
           (select string_agg(distinct e.engineer_name, ', ') from call_engineers ce join service_calls c on c.id = ce.call_id join engineers e on e.id = ce.engineer_id join tickets t3 on t3.id = c.ticket_id
              where t3.project_id = ${p.name} and t3.deleted_at is null and c.deleted_at is null and c.status <> 'Cancelled') as engineers,
           max(t.updated_at) as last
    from tickets t where t.project_id = ${p.name} and t.deleted_at is null and ${T}`)).rows[0] as Record<string, unknown>;
  return {
    ...p,
    stats: { workOrders: Number(s.total), completed: Number(s.done), pending: Number(s.pending), visits: Number(s.visits), engineers: (s.engineers as string) ?? '', lastActivity: s.last ? new Date(s.last as string).toISOString() : null },
    canReport: may(ctx.access, 'report'),
  };
}

export async function projectById(db: Db, id: number) {
  const [p] = await db.select().from(erpProjects).where(eq(erpProjects.id, id)).limit(1);
  if (!p) throw notFound('Project');
  return p;
}
